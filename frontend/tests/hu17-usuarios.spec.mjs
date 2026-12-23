import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { aislarNavegacion, iniciarVite } from "./fixture-registro.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient } = requireBackend("mongodb");
const host = "127.0.0.1";
const uri = `mongodb://${host}:27017/?serverSelectionTimeoutMS=3000`;
const nombreBase = `bmvision_hu17_ui_${randomUUID().replaceAll("-", "")}`;
const clave = "BalonmanoPrueba17!";
const correoAdmin = "admin@example.test";
const correoNormal = "alba@example.test";
const correoLargo = "zoe.entrenamiento.balonmano@example.test";
const rutaListado = "/api/v1/usuarios";
const patronListado = `**${rutaListado}`;
const tituloUsuarios = "Gestión de usuarios";
const filaFicticia = {
  id: "507f1f77bcf86cd799439011",
  nombre: "Cuenta recuperada",
  correo: "recuperada@example.test",
  rol: "USER",
};

let frontend;
let servidorApi;
let cliente;
let usuarios;
let basePropia;

test.beforeAll(async () => {
  cliente = new MongoClient(uri);
  await cliente.connect();
  const base = cliente.db(nombreBase);
  assert.equal((await base.listCollections({}, { nameOnly: true }).toArray()).length, 0);
  basePropia = base;
  usuarios = await conectarUsuarios({ uri, nombreBase });
  const sesiones = await usuarios.conectarSesiones();
  const partidos = await usuarios.conectarPartidos();

  let app;
  servidorApi = createServer((peticion, respuesta) => app(peticion, respuesta));
  servidorApi.listen(0, host);
  await once(servidorApi, "listening");
  frontend = await iniciarVite(servidorApi);
  const configuracion = leerConfiguracionAutenticacion({
    NODE_ENV: "test",
    AUTH_ORIGEN: frontend.url,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
    AUTH_JWT_ISSUER: "bmvision-hu17-ui-pruebas",
    AUTH_JWT_AUDIENCE: "bmvision-hu17-ui-pruebas",
  }, host);
  app = crearApp({ crearUsuario: usuarios.crearUsuario, autenticacion: { configuracion, sesiones, usuarios }, partidos });

  const cuentas = [["Zoé Vega", correoLargo], ["Alba Martín", correoNormal], ["Lucía Ruiz", correoAdmin]];
  for (const [nombre, correo] of cuentas) {
    const registro = await fetch(frontend.url + "/api/v1/auth/registro", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nombre, correo, contrasena: clave }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(registro.status, 201);
  }
  const promocion = await base.collection("usuarios").updateOne({ correo: correoAdmin }, { $set: { rol: "ADMIN" } });
  assert.equal(promocion.modifiedCount, 1);
});

test.afterAll(async () => {
  try {
    await frontend?.cerrar();
  } finally {
    try {
      if (servidorApi?.listening) {
        const cerrado = once(servidorApi, "close");
        servidorApi.close();
        servidorApi.closeAllConnections();
        await cerrado;
      }
    } finally {
      try {
        await usuarios?.cerrar();
      } finally {
        try {
          await basePropia?.dropDatabase();
        } finally {
          await cliente?.close();
        }
      }
    }
  }
});

function enlaceUsuarios(page) {
  return page.getByRole("link", { name: "Usuarios", exact: true });
}

function tablaUsuarios(page) {
  return page.getByRole("table", { name: tituloUsuarios });
}

async function iniciarSesion(page, correo) {
  await aislarNavegacion(page, frontend.url);
  await page.goto(frontend.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/login");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  expect((await login).status()).toBe(200);
  await expect(page).toHaveURL(frontend.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

test("HU17-C01 un administrador ve el orden de correos, ambos roles y el contador real", async ({ page }) => {
  await iniciarSesion(page, correoAdmin);
  const respuesta = page.waitForResponse((response) => new URL(response.url()).pathname === rutaListado);
  await enlaceUsuarios(page).click();
  expect((await respuesta).status()).toBe(200);
  await expect(page).toHaveURL(frontend.url + "/app/usuarios");
  await expect(page.getByText("3 usuarios registrados", { exact: true })).toBeVisible();

  const filas = tablaUsuarios(page).locator("tbody tr");
  await expect(filas).toHaveCount(3);
  await expect(filas.locator("td:nth-child(2)")).toHaveText([correoAdmin, correoNormal, correoLargo]);
  await expect(filas.locator("td:nth-child(3)")).toHaveText(["ADMIN", "USER", "USER"]);
});

test("HU17-C02 un usuario normal no ve el enlace ni puede cargar la ruta directa", async ({ page }) => {
  const solicitudes = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === rutaListado) solicitudes.push(request);
  });
  await iniciarSesion(page, correoNormal);
  await expect(enlaceUsuarios(page)).toHaveCount(0);

  await page.goto(frontend.url + "/app/usuarios");
  await expect(page).toHaveURL(frontend.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: tituloUsuarios })).toHaveCount(0);
  await expect(enlaceUsuarios(page)).toHaveCount(0);
  expect(solicitudes).toHaveLength(0);
});

test("HU17-C05 carga, error, reintento y lista vacía con fixture de interfaz", async ({ page }) => {
  await iniciarSesion(page, correoAdmin);
  const liberarError = Promise.withResolvers();
  let fase = "error";
  await page.route(patronListado, async (route) => {
    if (fase === "error") {
      await liberarError.promise;
      await route.fulfill({ status: 500, json: { mensaje: "Error ficticio de lectura." } });
      return;
    }

    await route.fulfill({ json: { usuarios: fase === "reintento" ? [filaFicticia] : [] } });
  });

  try {
    await enlaceUsuarios(page).click();
    await expect(page.getByRole("status").filter({ hasText: "Cargando usuarios…" })).toBeVisible();
    await expect(tablaUsuarios(page)).toHaveCount(0);
    liberarError.resolve();
    await expect(page.getByRole("alert").filter({ hasText: "No se pudo cargar el listado de usuarios" })).toBeVisible();
    fase = "reintento";
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect(tablaUsuarios(page).getByRole("cell", { name: filaFicticia.correo, exact: true })).toBeVisible();
    await expect(page.getByText("1 usuario registrado", { exact: true })).toBeVisible();

    fase = "vacio";
    await page.reload();
    await expect(page.getByText("0 usuarios registrados", { exact: true })).toBeVisible();
    await expect(page.getByText("No hay usuarios registrados.", { exact: true })).toBeVisible();
    await expect(tablaUsuarios(page)).toHaveCount(0);
  } finally {
    liberarError.resolve();
  }
});

async function comprobarConsultaObsoleta(page, salir) {
  const respuestaLista = Promise.withResolvers();
  const liberar = Promise.withResolvers();
  const envio = Promise.withResolvers();
  const retener = async (route) => {
    try {
      const respuesta = await route.fetch();
      respuestaLista.resolve(respuesta);
      await liberar.promise;
      await route.fulfill({ response: respuesta });
    } finally {
      envio.resolve();
    }
  };
  await page.route(patronListado, retener);
  try {
    await enlaceUsuarios(page).click();
    await expect(page.getByRole("status").filter({ hasText: "Cargando usuarios…" })).toBeVisible();
    const respuesta = await respuestaLista.promise;
    expect(respuesta.status()).toBe(200);
    expect((await respuesta.json()).usuarios.map(({ correo }) => correo)).toContain(correoAdmin);

    await salir();
    liberar.resolve();
    await envio.promise;
    await expect(tablaUsuarios(page)).toHaveCount(0);
    await expect(page.getByText(correoAdmin, { exact: true })).toHaveCount(0);
  } finally {
    liberar.resolve();
    await page.unroute(patronListado, retener);
  }
}

test("HU17-C06 navegación, móvil y descarte al salir o cerrar sesión", async ({ page, browser }) => {
  await iniciarSesion(page, correoAdmin);
  await enlaceUsuarios(page).click();
  await expect(page.getByRole("heading", { name: tituloUsuarios })).toBeVisible();
  await expect(tablaUsuarios(page).getByRole("cell", { name: correoLargo, exact: true })).toBeVisible();

  const movil = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, hasTouch: true,
    storageState: await page.context().storageState(), serviceWorkers: "block",
  });
  try {
    const paginaMovil = await movil.newPage();
    await aislarNavegacion(paginaMovil, frontend.url);
    await paginaMovil.goto(frontend.url + "/app/usuarios");
    const tabla = tablaUsuarios(paginaMovil);
    await expect(tabla.getByRole("columnheader")).toHaveText(["Nombre", "Correo electrónico", "Rol"]);
    await expect(tabla.getByRole("cell", { name: correoLargo, exact: true })).toBeVisible();
    await expect(tabla.getByText("ADMIN", { exact: true })).toBeVisible();
    await expect(tabla.getByText("USER", { exact: true })).toHaveCount(2);
    expect(await paginaMovil.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await movil.close();
  }

  const irAlPanel = async () => {
    await page.getByRole("link", { name: "Panel principal", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
  };
  await irAlPanel();
  await comprobarConsultaObsoleta(page, irAlPanel);

  await comprobarConsultaObsoleta(page, async () => {
    const cierre = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/logout");
    await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
    expect((await cierre).status()).toBe(204);
    await expect(page).toHaveURL(frontend.url + "/");
  });
});
