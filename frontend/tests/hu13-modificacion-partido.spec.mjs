import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { aislarNavegacion, claveFicticia, iniciarFrontendAislado } from "./fixture-registro.mjs";
import { iniciarStackLogin } from "./fixture-login.mjs";

const idA = "65f000000000000000000001";
const idB = "65f000000000000000000002";
const rutaSesion = "/api/v1/auth/sesion";
const rutaCsrf = "/api/v1/auth/csrf";
const rutaPartidos = "/api/v1/partidos";
const tokenA = "A".repeat(43);
const tokenB = "B".repeat(43);
const partidoInicial = {
  id: idA,
  equipoLocal: "Balonmano Local",
  equipoVisitante: "Balonmano Visitante",
  fecha: "2026-03-10",
  ubicacion: "Pabellón Central",
  marcador: { local: 2, visitante: 1 },
};
let frontend;
const estados = new WeakMap();

function diferida() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

function fichaPublica(body, id = idA) {
  return {
    id,
    equipoLocal: body.equipoLocal,
    equipoVisitante: body.equipoVisitante,
    fecha: body.fecha,
    ...(body.ubicacion ? { ubicacion: body.ubicacion } : {}),
    ...(body.marcador ? { marcador: body.marcador } : {}),
  };
}

async function responder(route, status, json, headers = {}) {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(json),
  });
}

function estadoInicial() {
  return {
    cuenta: "cuenta-a",
    partido: { ...partidoInicial, marcador: { ...partidoInicial.marcador } },
    sesiones: 0,
    csrfCalls: 0,
    token: tokenA,
    tokenHandler: null,
    sessionHandler: null,
    detailHandler: null,
    listHandler: null,
    putHandler: null,
    logoutHandler: null,
    puts: [],
    csrfHeaders: [],
    gets: [],
    logouts: 0,
  };
}

async function interceptarApi(page, state) {
  estados.set(page, state);
  await aislarNavegacion(page, frontend.url);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    if (path === rutaSesion && method === "GET") {
      state.sesiones += 1;
      return state.sessionHandler
        ? state.sessionHandler(route, state)
        : responder(route, 200, { usuario: { id: state.cuenta, rol: "USER" } });
    }
    if (path === rutaCsrf && method === "GET") {
      state.csrfCalls += 1;
      if (state.tokenHandler) return state.tokenHandler(route, state);
      return responder(route, 200, { token: state.token });
    }
    if (path === "/api/v1/auth/logout" && method === "POST") {
      state.logouts += 1;
      return state.logoutHandler ? state.logoutHandler(route, state) : route.fulfill({ status: 204, body: "" });
    }
    if (path === rutaPartidos && method === "GET") {
      return state.listHandler
        ? state.listHandler(route, state)
        : responder(route, 200, { partidos: [state.partido] });
    }
    if (path.startsWith(`${rutaPartidos}/`)) {
      const id = path.slice(rutaPartidos.length + 1);
      if (method === "GET") {
        state.gets.push(id);
        if (state.detailHandler) return state.detailHandler(route, id, state);
        if (id !== idA) return responder(route, 404, { mensaje: "No se encontró el partido solicitado." });
        return responder(route, 200, state.partido);
      }
      if (method === "PUT") {
        const body = request.postDataJSON();
        state.puts.push(body);
        state.csrfHeaders.push(request.headers()["x-csrf-token"]);
        if (state.putHandler) return state.putHandler(route, body, request, state);
        state.partido = fichaPublica(body, id);
        return responder(route, 200, state.partido);
      }
    }
    return responder(route, 404, { mensaje: "No encontrado." });
  });
}

async function abrirEdicion(page, id = idA) {
  await page.goto(`${frontend.url}/app/partidos/${id}/editar`);
  await expect(page.getByRole("heading", { name: "Editar partido", exact: true })).toBeVisible();
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeVisible();
}

async function rellenarPartido(page, overrides = {}) {
  await page.getByLabel("Equipo local", { exact: true }).fill(overrides.equipoLocal ?? "Balonmano Local actualizado");
  await page.getByLabel("Equipo visitante", { exact: true }).fill(overrides.equipoVisitante ?? "Balonmano Visitante actualizado");
  await page.getByLabel("Fecha del partido", { exact: true }).fill(overrides.fecha ?? "2026-04-12");
  await page.getByLabel("Ubicación (opcional)", { exact: true }).fill(overrides.ubicacion ?? "Pabellón Norte");
  if (overrides.marcador !== null) {
    await page.getByLabel("Resultado local", { exact: true }).fill(String(overrides.marcador?.local ?? 3));
    await page.getByLabel("Resultado visitante", { exact: true }).fill(String(overrides.marcador?.visitante ?? 2));
  }
}

async function enviarFormulario(page) {
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
}

async function dispatchSubmit(page) {
  await page.locator("form.partido-formulario").evaluate((form) => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function contraste(foreground, background) {
  const luminancia = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number)
    .map((value) => { const channel = value / 255; return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  const texto = luminancia(foreground);
  const fondo = luminancia(background);
  return (Math.max(texto, fondo) + 0.05) / (Math.min(texto, fondo) + 0.05);
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

test.beforeEach(async ({ page, browserName }, testInfo) => {
  expect(testInfo.project.use.browserName).toBe(browserName);
  await interceptarApi(page, estadoInicial());
});

test("HU13-FE01 detalle ofrece Editar; ruta privada admite acceso directo y recarga", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE01 forma parte del conjunto Chromium.");
  await page.goto(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  const editar = page.getByRole("link", { name: "Editar partido", exact: true });
  await expect(editar).toBeVisible();
  await expect(editar.locator("svg")).toBeVisible();
  await editar.click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}/editar`);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Editar partido", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Secciones de la plataforma" }).getByRole("link", { name: "Mis partidos", exact: true }))
    .toHaveAttribute("aria-current", "page");

  const otra = await page.context().newPage();
  await interceptarApi(otra, { ...estadoInicial(), sessionHandler: (route) => responder(route, 401, { mensaje: "sesión inválida" }) });
  await otra.goto(`${frontend.url}/app/partidos/${idA}/editar`);
  await expect(otra).toHaveURL(`${frontend.url}/login`);
  await expect(otra.getByRole("heading", { name: "Editar partido", exact: true })).toHaveCount(0);
  await otra.close();
});

test("HU13-FE02 precarga los datos del ID pedido y rechaza respuestas de otro partido", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE02 forma parte del conjunto Chromium.");
  const state = estados.get(page);
  let fase = "json";
  state.detailHandler = (route, id) => {
    if (fase === "json") return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    if (fase === "id") return responder(route, 200, { ...state.partido, id: idB });
    if (fase === "interno") return responder(route, 200, { ...state.partido, idUsuario: "privado" });
    return responder(route, 200, { ...state.partido, id });
  };
  await page.goto(`${frontend.url}/app/partidos/${idA}/editar`);
  await expect(page.getByRole("heading", { name: "Editar partido", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "No se pudo cargar el partido" })).toBeVisible();
  const reintentar = page.getByRole("button", { name: "Volver a consultar", exact: true });
  for (const proxima of ["id", "interno", "ok"]) {
    fase = proxima;
    await reintentar.click();
    if (proxima !== "ok") await expect(page.getByRole("alert").filter({ hasText: "No se pudo cargar el partido" })).toBeVisible();
  }
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveValue(partidoInicial.equipoLocal);
  await expect(page.getByLabel("Fecha del partido", { exact: true })).toHaveValue("2026-03-10");
  await expect(page.getByLabel("Ubicación (opcional)", { exact: false })).toHaveValue(partidoInicial.ubicacion);
  await expect(page.getByLabel("Resultado local", { exact: true })).toHaveValue("2");
});

test("HU13-FE03 edita los campos y envía la representación completa permitida", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE03 forma parte del conjunto Chromium.");
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  const state = estados.get(page);
  expect(state.puts).toHaveLength(1);
  expect(state.puts[0]).toEqual({
    equipoLocal: "Balonmano Local actualizado",
    equipoVisitante: "Balonmano Visitante actualizado",
    fecha: "2026-04-12",
    ubicacion: "Pabellón Norte",
    marcador: { local: 3, visitante: 2 },
  });
  for (const prohibida of ["id", "_id", "idUsuario", "fechaRegistro"]) expect(state.puts[0]).not.toHaveProperty(prohibida);
  await expect(page.getByRole("heading", { name: "Balonmano Local actualizado", exact: true })).toBeVisible();
});

test("HU13-FE04 mantiene y actualiza la confirmación tras el GET del detalle", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE04 forma parte del conjunto Chromium.");
  const state = estados.get(page);
  const llegadaGet = diferida();
  const liberarGet = diferida();
  state.detailHandler = async (route, id, current) => {
    if (current.puts.length > 0) { llegadaGet.resolver(); await liberarGet.promesa; }
    return responder(route, 200, current.partido);
  };
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await llegadaGet.promesa;
  await expect(page.getByRole("status").filter({ hasText: "Los cambios se guardaron correctamente. El detalle se está actualizando." })).toBeVisible();
  liberarGet.resolver();
  await expect(page.getByRole("status").filter({ hasText: "Los cambios se guardaron correctamente." }).first()).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Los cambios se guardaron correctamente." }).first()).not.toContainText("El detalle se está actualizando");
});

test("HU13-FE05 diferencia PUT confirmado de fallo al recuperar el detalle", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE05 forma parte del conjunto Chromium.");
  const state = estados.get(page);
  let reintentoDetalle = false;
  const estadosDetalle = [];
  const identidadesSesion = [];
  state.sessionHandler = (route, current) => {
    identidadesSesion.push(current.cuenta);
    return responder(route, 200, { usuario: { id: current.cuenta, rol: "USER" } });
  };
  state.detailHandler = (route, _id, current) => {
    const status = current.puts.length > 0 && !reintentoDetalle ? 500 : 200;
    estadosDetalle.push(status);
    return status === 500 ? responder(route, 500, { mensaje: "interno" }) : responder(route, 200, current.partido);
  };
  await abrirEdicion(page);
  await rellenarPartido(page);
  const respuestaPut = page.waitForResponse((response) => new URL(response.url()).pathname === `${rutaPartidos}/${idA}` && response.request().method() === "PUT");
  await enviarFormulario(page);
  expect((await respuestaPut).status()).toBe(200);
  await expect(page.getByRole("status").filter({ hasText: "Los cambios se guardaron correctamente, pero no se pudo recuperar el detalle actualizado." })).toBeVisible();
  expect(state.puts).toHaveLength(1);
  expect(estadosDetalle).toContain(500);
  expect(state.cuenta).toBe("cuenta-a");
  reintentoDetalle = true;
  await page.getByRole("button", { name: "Comprobar sesión de nuevo", exact: true }).click();
  expect(identidadesSesion).toContain("cuenta-a");
  await expect(page.getByRole("heading", { name: "Balonmano Local actualizado", exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Los cambios se guardaron correctamente." }).first()).toBeVisible();
  expect(estadosDetalle).toContain(200);
  expect(state.puts).toHaveLength(1);
});

test("HU13-FE06 omitir ubicación y marcador elimina ambos opcionales", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE06 forma parte del conjunto Chromium.");
  await abrirEdicion(page);
  await expect(page.locator("form.partido-formulario fieldset.partido-campos")).toBeEnabled();
  const ubicacion = page.getByLabel("Ubicación (opcional)", { exact: false });
  const local = page.getByLabel("Resultado local", { exact: true });
  const visitante = page.getByLabel("Resultado visitante", { exact: true });
  await ubicacion.fill("");
  await expect.poll(() => ubicacion.inputValue()).toBe("");
  await local.fill("");
  await visitante.fill("");
  await expect(local).toHaveValue("");
  await expect(visitante).toHaveValue("");
  await page.getByLabel("Equipo local", { exact: true }).fill("Local sin opcionales");
  await enviarFormulario(page);
  const body = estados.get(page).puts[0];
  expect(body).not.toHaveProperty("ubicacion");
  expect(body).not.toHaveProperty("marcador");
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador desconocido']")).toBeVisible();
  await expect(page.getByText("Ubicación", { exact: true })).toHaveCount(0);

  const espacios = await page.context().newPage();
  const stateEspacios = estadoInicial();
  await interceptarApi(espacios, stateEspacios);
  await abrirEdicion(espacios);
  await expect(espacios.locator("form.partido-formulario fieldset.partido-campos")).toBeEnabled();
  const ubicacionEspacios = espacios.getByLabel("Ubicación (opcional)", { exact: false });
  await ubicacionEspacios.fill("   ");
  await espacios.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  const valorConEspacios = await ubicacionEspacios.inputValue();
  await espacios.getByLabel("Equipo local", { exact: true }).fill("Local con ubicación en blanco");
  await enviarFormulario(espacios);
  const bodyEspacios = stateEspacios.puts[0];
  console.log("HU13-FE06 whitespace DOM y PUT", JSON.stringify({ valorConEspacios, bodyEspacios }));
  expect(valorConEspacios).toBe("   ");
  expect(bodyEspacios).not.toHaveProperty("ubicacion");
  await espacios.close();
});

test("HU13-FE07 0-0 explícito no equivale a marcador desconocido", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE07 forma parte del conjunto Chromium.");
  await abrirEdicion(page);
  await page.getByLabel("Resultado local", { exact: true }).fill("0");
  await page.getByLabel("Resultado visitante", { exact: true }).fill("0");
  await page.getByLabel("Equipo local", { exact: true }).fill("Local 0-0");
  await enviarFormulario(page);
  expect(estados.get(page).puts[0].marcador).toEqual({ local: 0, visitante: 0 });
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador: 0 a 0']")).toBeVisible();
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador desconocido']")).toHaveCount(0);
});

test("HU13-FE08 valida campos accesiblemente y enfoca el primer error", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE08 forma parte del conjunto Chromium.");
  await abrirEdicion(page);
  await page.getByLabel("Equipo local", { exact: true }).fill(" ");
  await page.getByLabel("Equipo visitante", { exact: true }).fill(" ");
  await page.getByLabel("Resultado local", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  const local = page.getByLabel("Equipo local", { exact: true });
  await expect(local).toHaveAttribute("aria-invalid", "true");
  await expect(local).toHaveAttribute("aria-describedby", "editar-equipoLocal-error");
  await expect(local).toBeFocused();
  expect(estados.get(page).puts).toHaveLength(0);
  await page.getByLabel("Equipo local", { exact: true }).fill("L".repeat(101));
  await page.getByLabel("Resultado visitante", { exact: true }).fill("1.5");
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Resultado visitante", { exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(estados.get(page).puts).toHaveLength(0);
});

test("HU13-FE09 cancelar sin cambios vuelve al detalle sin diálogo ni PUT", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "FE09 forma parte del conjunto Chromium.");
  await abrirEdicion(page);
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(estados.get(page).puts).toHaveLength(0);
});

test("HU13-FE10 advierte cambios sucios y permite permanecer o descartar", async ({ page }) => {
  await abrirEdicion(page);
  await page.getByLabel("Equipo local", { exact: true }).fill("Cambio temporal");
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  const dialogo = page.getByRole("alertdialog", { name: "Cambios sin guardar" });
  await expect(dialogo).toBeVisible();
  await dialogo.getByRole("button", { name: "Seguir editando", exact: true }).click();
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveValue("Cambio temporal");
  await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
  await expect(dialogo).toBeVisible();
  await dialogo.getByRole("button", { name: "Abandonar cambios", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/perfil`);
  expect(estados.get(page).puts).toHaveLength(0);
});

test("HU13-FE11 beforeunload real si el motor lo expone; logout no queda bloqueado", async ({ page }) => {
  await abrirEdicion(page);
  await page.getByLabel("Equipo local", { exact: true }).fill("Cambio dirty");
  const dialogs = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  await page.goto(`${frontend.url}/`, { waitUntil: "domcontentloaded", timeout: 10_000 });
  if (dialogs.length) expect(dialogs).toContain("beforeunload");
  else test.info().annotations.push({ type: "limitación del motor", description: "Este motor no expuso un diálogo beforeunload en la navegación de documento; la advertencia SPA se comprobó en FE10." });

  // La navegación real confirma beforeunload; el logout se comprueba en un nuevo formulario sucio.
  await abrirEdicion(page);
  await page.getByLabel("Equipo local", { exact: true }).fill("Logout dirty");
  await page.getByRole("button", { name: "Cerrar sesión", exact: false }).click();
  await expect(page).toHaveURL(`${frontend.url}/`);
  await expect(page.getByRole("heading", { name: "Logout dirty", exact: true })).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(estados.get(page).logouts).toBe(1);
  expect(estados.get(page).puts).toHaveLength(0);

  // Tras escritura confirmada, una recarga no debe pedir confirmación.
  const fresh = await page.context().newPage();
  const freshState = estadoInicial();
  await interceptarApi(fresh, freshState);
  await abrirEdicion(fresh);
  await fresh.getByLabel("Equipo local", { exact: true }).fill("Editado");
  await enviarFormulario(fresh);
  await expect(fresh).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await expect(fresh.locator(".detalle-partido-aviso-actualizacion")).toHaveText("Los cambios se guardaron correctamente.");
  const postSaveDialogs = [];
  fresh.on("dialog", async (dialog) => { postSaveDialogs.push(dialog.type()); await dialog.accept(); });
  await fresh.reload({ waitUntil: "domcontentloaded", timeout: 10_000 });
  expect(postSaveDialogs).toHaveLength(0);
  await fresh.close();
});

test("HU13-FE12 bloquea el doble envío PUT", async ({ page }) => {
  const state = estados.get(page);
  const llegada = diferida();
  const liberar = diferida();
  state.putHandler = async (route, body, _request, current) => {
    llegada.resolver();
    await liberar.promesa;
    current.partido = fichaPublica(body);
    return responder(route, 200, current.partido);
  };
  await abrirEdicion(page);
  await rellenarPartido(page);
  const boton = page.getByRole("button", { name: "Guardar cambios", exact: true });
  await boton.dblclick({ delay: 50 });
  await llegada.promesa;
  await expect(page.getByRole("button", { name: /Guardar cambios|Guardando/ })).toBeDisabled();
  await dispatchSubmit(page);
  expect(state.puts).toHaveLength(1);
  liberar.resolver();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
});

test("HU13-FE13 descarta CSRF de cuenta antigua y reintenta tras timeout tardío", async ({ page }) => {
  const state = estados.get(page);
  const csrfAnterior = diferida();
  let liberarCsrfCuentaA = true;
  state.tokenHandler = (route, current) => {
    if (current.cuenta === "cuenta-a" && liberarCsrfCuentaA) return csrfAnterior.promesa.then(() => responder(route, 200, { token: tokenA }));
    return responder(route, 200, { token: tokenB });
  };
  await abrirEdicion(page);
  await expect.poll(() => state.csrfCalls).toBeGreaterThan(0);
  state.cuenta = "cuenta-b";
  await page.reload();
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  liberarCsrfCuentaA = false;
  csrfAnterior.resolver();
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  expect(state.csrfHeaders.at(-1)).toBe(tokenB);

  const segunda = await page.context().newPage();
  const stateB = estadoInicial();
  const csrfPausado = diferida();
  let bloquearFaseCsrf = true;
  stateB.tokenHandler = (route) => bloquearFaseCsrf
    ? csrfPausado.promesa.then(() => responder(route, 200, { token: tokenA }))
    : responder(route, 200, { token: tokenB });
  await interceptarApi(segunda, stateB);
  await segunda.clock.install();
  await abrirEdicion(segunda);
  await expect.poll(() => stateB.csrfCalls).toBeGreaterThan(0);
  await segunda.clock.runFor(15_001);
  await expect(segunda.getByRole("alert").filter({ hasText: "No se pudo preparar la protección de seguridad." })).toBeVisible();
  bloquearFaseCsrf = false;
  csrfPausado.resolver();
  await segunda.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(segunda.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  await segunda.getByLabel("Equipo local", { exact: true }).fill("Edición cuenta B");
  await enviarFormulario(segunda);
  await expect(segunda).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  expect(stateB.csrfHeaders.at(-1)).toBe(tokenB);
  await segunda.close();
});

test("HU13-FE14 401 revalida sesión y no vuelve a enviar PUT", async ({ page }) => {
  const state = estados.get(page);
  let escrituraIniciada = false;
  let revalidacionObservada = false;
  state.putHandler = (route) => { escrituraIniciada = true; return responder(route, 401, { mensaje: "sesión inválida" }); };
  state.sessionHandler = (route, current) => {
    if (escrituraIniciada) revalidacionObservada = true;
    return escrituraIniciada
      ? responder(route, 401, { mensaje: "sesión vencida" })
      : responder(route, 200, { usuario: { id: current.cuenta, rol: "USER" } });
  };
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect(page).toHaveURL(/\/login$/);
  expect(state.puts).toHaveLength(1);
  expect(revalidacionObservada).toBe(true);
});

test("HU13-FE15 StrictMode cancela montaje normal sin falso timeout ni respuesta obsoleta", async ({ page }) => {
  const state = estados.get(page);
  state.partido = { ...state.partido, equipoLocal: "Strict actualizado" };
  state.putHandler = (_route, body, _request, current) => {
    current.partido = fichaPublica(body);
    return responder(_route, 200, current.partido);
  };
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu13Pendientes = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (init.method === "PUT" && url.pathname === `/api/v1/partidos/${"65f000000000000000000001"}`) {
        return new Promise((resolve) => {
          const item = { resolve, signal: init.signal, abortada: Boolean(init.signal?.aborted) };
          init.signal?.addEventListener("abort", () => { item.abortada = true; }, { once: true });
          window.__hu13Pendientes.push(item);
        });
      }
      return original(input, init);
    };
  });
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect.poll(() => page.evaluate(() => window.__hu13Pendientes.length)).toBeGreaterThan(0);
  const active = await page.evaluate(() => window.__hu13Pendientes.find((item) => !item.abortada));
  expect(active).toBeTruthy();
  await page.evaluate((token) => {
    const item = window.__hu13Pendientes.find((request) => !request.abortada);
    item.resolve(new Response(JSON.stringify({ id: "65f000000000000000000001", equipoLocal: "Strict actualizado", equipoVisitante: "Visitante actualizado", fecha: "2026-04-12", ubicacion: "Pabellón Norte", marcador: { local: 3, visitante: 2 } }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
  }, tokenA);
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await page.evaluate(() => {
    for (const item of window.__hu13Pendientes.filter((request) => request.abortada)) {
      item.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
    }
  });
  expect(state.puts).toHaveLength(0);
  await expect(page.getByRole("heading", { name: "Strict actualizado", exact: true })).toBeVisible();
});

test("HU13-FE16 timeout de fetch ignora AbortSignal, conserva formulario y descarta 200 tardío", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu13Put = null;
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (init.method === "PUT" && url.pathname.startsWith("/api/v1/partidos/")) {
        return new Promise((resolve) => { window.__hu13Put = { resolve, body: init.body, signal: init.signal }; });
      }
      return original(input, init);
    };
  });
  await page.clock.install();
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect.poll(() => page.evaluate(() => Boolean(window.__hu13Put))).toBe(true);
  await page.clock.runFor(15_001);
  await expect(page.getByRole("alert").filter({ hasText: "El partido podría haberse actualizado" })).toBeVisible();
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveValue("Balonmano Local actualizado");
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeDisabled();
  await page.evaluate(() => window.__hu13Put.resolve(new Response(JSON.stringify({ ...JSON.parse(window.__hu13Put.body), id: "65f000000000000000000001" }), { status: 200, headers: { "Content-Type": "application/json" } })));
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}/editar`);
  expect(estados.get(page).puts).toHaveLength(0);
});

test("HU13-FE17 timeout efectivo durante lectura JSON del PUT", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu13Json = false;
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (init.method === "PUT" && url.pathname.startsWith("/api/v1/partidos/")) {
        return Promise.resolve({ status: 200, json: () => { window.__hu13Json = true; return new Promise(() => {}); } });
      }
      return original(input, init);
    };
  });
  await page.clock.install();
  await abrirEdicion(page);
  await rellenarPartido(page);
  await enviarFormulario(page);
  await expect.poll(() => page.evaluate(() => window.__hu13Json)).toBe(true);
  await page.clock.runFor(15_001);
  await expect(page.getByRole("alert").filter({ hasText: "El partido podría haberse actualizado" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeDisabled();
});

test("HU13-FE18 transporte, 500, 200 ilegible/ID ajeno bloquean también submit manual", async ({ page }) => {
  const escenarios = [
    ["transport", async (route) => route.abort("connectionreset")],
    ["500", async (route) => responder(route, 500, { mensaje: "interno" })],
    ["malformado", async (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{" })],
    ["id", async (route, body, _request, state) => responder(route, 200, fichaPublica(body, idB))],
  ];
  for (const [name, handler] of escenarios) {
    const current = name === "transport" ? estados.get(page) : estadoInicial();
    const target = name === "transport" ? page : await page.context().newPage();
    if (target !== page) await interceptarApi(target, current);
    current.putHandler = handler;
    await abrirEdicion(target);
    await target.getByLabel("Equipo local", { exact: true }).fill(`Intento ${name}`);
    await enviarFormulario(target);
    await expect(target.getByRole("alert").filter({ hasText: "podría haberse actualizado" })).toBeVisible();
    const putCount = current.puts.length;
    await dispatchSubmit(target);
    expect(current.puts).toHaveLength(putCount);
    await expect(target.getByRole("button", { name: "Guardar cambios", exact: true })).toBeDisabled();
    if (target !== page) await target.close();
  }
});

test("HU13-FE19 fallos GET mantienen bloqueo; reconciliación válida devuelve control sin PUT", async ({ page }) => {
  const state = estados.get(page);
  const fases = ["500", "malformado", "id-erroneo", "discrepante"];
  let bodyEnviado;
  let fase = 0;
  state.putHandler = async (_route, body) => { bodyEnviado = body; return new Promise(() => {}); };
  state.detailHandler = (route, id, current) => {
    if (current.puts.length === 0) return responder(route, 200, current.partido);
    const actual = fases[Math.min(fase, fases.length - 1)];
    fase += 1;
    if (actual === "500") return responder(route, 500, { mensaje: "interno" });
    if (actual === "malformado") return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    if (actual === "id-erroneo") return responder(route, 200, { ...fichaPublica(bodyEnviado), id: idB });
    if (actual === "discrepante") return responder(route, 200, current.partido);
    return responder(route, 200, fichaPublica(bodyEnviado, id));
  };
  await page.clock.install();
  await abrirEdicion(page);
  await page.getByLabel("Equipo local", { exact: true }).fill("Deseado por el usuario");
  await enviarFormulario(page);
  await page.clock.runFor(15_001);
  await expect(page.getByRole("button", { name: "Consultar estado actual", exact: true })).toBeVisible();
  for (let intento = 0; intento < 3; intento += 1) {
    await page.getByRole("button", { name: "Consultar estado actual", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "No se pudo consultar el estado" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeDisabled();
    await dispatchSubmit(page);
    expect(state.puts).toHaveLength(1);
  }
  expect(fase).toBe(3);
  await page.getByRole("button", { name: "Consultar estado actual", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No coincide con todos tus cambios" })).toBeVisible();
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeEnabled();
  await expect(page.getByRole("alert").filter({ hasText: "La petición anterior aún podría finalizar más tarde" })).toBeVisible();
  expect(state.puts).toHaveLength(1);

  const coincidente = await page.context().newPage();
  const stateCoincidente = estadoInicial();
  let cuerpoCoincidente;
  stateCoincidente.putHandler = async (_route, body) => { cuerpoCoincidente = body; return new Promise(() => {}); };
  stateCoincidente.detailHandler = (route, id, current) => current.puts.length === 0
    ? responder(route, 200, current.partido)
    : responder(route, 200, fichaPublica(cuerpoCoincidente, id));
  await interceptarApi(coincidente, stateCoincidente);
  await coincidente.clock.install();
  await abrirEdicion(coincidente);
  await coincidente.getByLabel("Equipo local", { exact: true }).fill("Deseado por el usuario");
  await enviarFormulario(coincidente);
  await coincidente.clock.runFor(15_001);
  await coincidente.getByRole("button", { name: "Consultar estado actual", exact: true }).click();
  await expect(coincidente).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  expect(stateCoincidente.puts).toHaveLength(1);
  await expect(coincidente.getByRole("status").filter({ hasText: "La consulta observó los cambios enviados" })).toBeVisible();
  await expect(coincidente.getByRole("status").filter({ hasText: "una petición anterior aún podría finalizar después de esta consulta" })).toBeVisible();
  await coincidente.close();
});

test("HU13-FE20 logout fallido revalida identidad y nunca restaura datos antiguos", async ({ page }) => {
  const state = estados.get(page);
  const logoutLlegada = diferida();
  const logoutResolver = diferida();
  const sesionRevalidada = diferida();
  const liberarSesion = diferida();
  const detalleSolicitado = diferida();
  const liberarDetalle = diferida();
  let logoutFallido = false;
  let identidadConfirmada = false;
  let detalleAntesDeConfirmar = false;
  state.logoutHandler = async (route) => {
    logoutLlegada.resolver();
    await logoutResolver.promesa;
    logoutFallido = true;
    state.cuenta = "cuenta-b";
    return responder(route, 500, { mensaje: "fallo" });
  };
  await page.goto(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: partidoInicial.equipoLocal, exact: true })).toBeVisible();
  state.sessionHandler = async (route) => {
    if (!logoutFallido) return responder(route, 200, { usuario: { id: "cuenta-a", rol: "USER" } });
    sesionRevalidada.resolver();
    await liberarSesion.promesa;
    identidadConfirmada = true;
    return responder(route, 200, { usuario: { id: "cuenta-b", rol: "USER" } });
  };
  state.detailHandler = async (route, id, current) => {
    if (logoutFallido) {
      if (!identidadConfirmada) detalleAntesDeConfirmar = true;
      detalleSolicitado.resolver();
      await liberarDetalle.promesa;
      return responder(route, 200, { ...current.partido, id, equipoLocal: "Partido cuenta B" });
    }
    return responder(route, 200, { ...current.partido, equipoLocal: "Partido cuenta B" });
  };
  await page.getByRole("button", { name: "Cerrar sesión", exact: false }).click();
  await expect(page.getByRole("heading", { name: partidoInicial.equipoLocal, exact: true })).toHaveCount(0);
  await logoutLlegada.promesa;
  logoutResolver.resolver();
  await sesionRevalidada.promesa;
  await expect(page.getByRole("heading", { name: partidoInicial.equipoLocal, exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toHaveCount(0);
  liberarSesion.resolver();
  await detalleSolicitado.promesa;
  expect(detalleAntesDeConfirmar).toBe(false);
  expect(identidadConfirmada).toBe(true);
  await expect(page.getByRole("heading", { name: partidoInicial.equipoLocal, exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toHaveCount(0);
  liberarDetalle.resolver();
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: partidoInicial.equipoLocal, exact: true })).toHaveCount(0);
});

test("HU13-FE21 responsive, equipos largos, marcador, accesibilidad, contraste y fecha", async ({ page }) => {
  const state = estados.get(page);
  state.partido = { ...partidoInicial, equipoLocal: "BM Vision Actualizado", equipoVisitante: "Balonmano Visitante" };
  await page.goto(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: "BM Vision Actualizado", exact: true })).toBeVisible();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    const dimensions = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client);
    await expect(page.getByRole("heading", { name: "BM Vision Actualizado", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Balonmano Visitante", exact: true })).toBeVisible();
    await expect(page.locator(".detalle-partido-marcador")).toBeVisible();
    if (viewport.width === 390) {
      for (const teamName of ["BM Vision Actualizado", "Balonmano Visitante"]) {
        const wordFragments = await page.getByRole("heading", { name: teamName, exact: true }).evaluate((heading) => {
          const text = heading.firstChild;
          const value = text?.textContent ?? "";
          return [...value.matchAll(/\S+/g)].map((match) => {
            const range = document.createRange();
            range.setStart(text, match.index);
            range.setEnd(text, match.index + match[0].length);
            return range.getClientRects().length;
          });
        });
        expect(wordFragments.length).toBeGreaterThan(1);
        expect(wordFragments.every((lineCount) => lineCount === 1)).toBe(true);
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await abrirEdicion(page);
  await expect(page.getByLabel("Fecha del partido", { exact: true })).toHaveValue("2026-03-10");
  const scoreLocal = await page.getByLabel("Resultado local", { exact: true }).boundingBox();
  const scoreVisitante = await page.getByLabel("Resultado visitante", { exact: true }).boundingBox();
  expect(scoreVisitante.y - (scoreLocal.y + scoreLocal.height)).toBeGreaterThanOrEqual(10);

  await page.getByLabel("Equipo local", { exact: true }).fill(" ");
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  const error = page.locator(".editar-partido-tarjeta .partido-mensaje-error");
  await expect(error).toContainText("Revisa los campos indicados");
  const errorColors = await error.evaluate((element) => ({
    foreground: getComputedStyle(element.querySelector("p")).color,
    background: getComputedStyle(element).backgroundColor,
  }));
  expect(contraste(errorColors.foreground, errorColors.background)).toBeGreaterThanOrEqual(4.5);

  await page.getByLabel("Equipo local", { exact: true }).fill("BM Vision Actualizado revisado");
  await page.getByLabel("Resultado local", { exact: true }).fill("3");
  await page.getByLabel("Resultado visitante", { exact: true }).fill("2");
  await page.getByLabel("Fecha del partido", { exact: true }).fill("2026-04-12");
  await enviarFormulario(page);
  expect(state.puts[0].fecha).toBe("2026-04-12");
  const confirmacion = page.locator(".detalle-partido-aviso-actualizacion");
  await expect(confirmacion).toHaveText("Los cambios se guardaron correctamente.");
  const successColors = await confirmacion.evaluate((element) => ({
    foreground: getComputedStyle(element).color,
    background: getComputedStyle(element).backgroundColor,
  }));
  expect(contraste(successColors.foreground, successColors.background)).toBeGreaterThanOrEqual(4.5);
});

test("HU13-FE22 flujo real registra, consulta, edita y refleja el listado en Mongo", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "FE22 usa MongoDB real una sola vez en Chromium.");
  const app = await iniciarStackLogin();
  try {
    await context.unrouteAll({ behavior: "wait" });
    await page.unrouteAll({ behavior: "wait" });
    await context.route("**/*", (route) => new URL(route.request().url()).origin === app.url
      ? route.fallback()
      : route.abort("blockedbyclient"));

    const correo = `hu13-${randomUUID()}@example.test`;
    await page.goto(`${app.url}/registro`);
    await page.getByLabel("Nombre", { exact: true }).fill("Cuenta HU13 ficticia");
    await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
    await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
    await page.getByLabel("Confirma la contraseña", { exact: true }).fill(claveFicticia);
    await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente");
    const login = await page.request.post(`${app.url}/api/v1/auth/login`, {
      headers: { Origin: app.url },
      data: { correo, contrasena: claveFicticia },
    });
    expect(login.status()).toBe(200);
    const identidad = await login.json();

    await page.goto(`${app.url}/app/partidos`);
    await page.getByRole("link", { name: "Registrar partido", exact: true }).click();
    await page.getByLabel("Equipo local", { exact: true }).fill("BM HU13 Local");
    await page.getByLabel("Equipo visitante", { exact: true }).fill("BM HU13 Visitante");
    await page.getByLabel("Fecha del partido", { exact: true }).fill("2026-03-10");
    await page.getByLabel("Ubicación (opcional)", { exact: false }).fill("Pabellón de prueba");
    await page.getByLabel("Resultado local", { exact: true }).fill("0");
    await page.getByLabel("Resultado visitante", { exact: true }).fill("0");
    const createdResponse = page.waitForResponse((response) => new URL(response.url()).pathname === rutaPartidos && response.request().method() === "POST");
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    const created = await createdResponse;
    expect(created.status()).toBe(201);
    const partido = await created.json();
    const before = await app.buscarPartido(partido.id);
    expect(before.idUsuario.toString()).toBe(identidad.usuario.id);

    await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
    await expect(page.getByText("BM HU13 Local", { exact: true })).toBeVisible();
    await page.locator(`a.mis-partidos-tarjeta[href="/app/partidos/${partido.id}"]`).click();
    await expect(page.getByRole("heading", { name: "BM HU13 Local", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Editar partido", exact: true }).click();
    await page.getByLabel("Equipo local", { exact: true }).fill("BM HU13 Local editado");
    await page.getByLabel("Equipo visitante", { exact: true }).fill("BM HU13 Visitante editado");
    await page.getByLabel("Fecha del partido", { exact: true }).fill("2026-04-12");
    await page.getByLabel("Ubicación (opcional)", { exact: false }).fill("Pabellón actualizado");
    await page.getByLabel("Resultado local", { exact: true }).fill("4");
    await page.getByLabel("Resultado visitante", { exact: true }).fill("3");
    const putResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `${rutaPartidos}/${partido.id}` && response.request().method() === "PUT");
    await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
    const put = await putResponse;
    expect(put.status()).toBe(200);
    expect(put.headers()["cache-control"]).toMatch(/no-store/i);
    expect((await put.json()).fecha).toBe("2026-04-12");
    await expect(page.getByRole("heading", { name: "BM HU13 Local editado", exact: true })).toBeVisible();
    await expect(page.getByText("12 de abril de 2026", { exact: true })).toBeVisible();
    const after = await app.buscarPartido(partido.id);
    expect(after).toMatchObject({
      equipoLocal: "BM HU13 Local editado",
      equipoVisitante: "BM HU13 Visitante editado",
      fecha: "2026-04-12",
      ubicacion: "Pabellón actualizado",
      marcador: { local: 4, visitante: 3 },
    });
    expect(after._id.toString()).toBe(partido.id);
    expect(after.idUsuario.toString()).toBe(identidad.usuario.id);
    expect(after.fechaRegistro).toEqual(before.fechaRegistro);

    await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
    await expect(page.getByText("BM HU13 Local editado", { exact: true })).toBeVisible();
    await expect(page.getByText("BM HU13 Visitante editado", { exact: true })).toBeVisible();
  } finally {
    await app.cerrar();
  }
});
