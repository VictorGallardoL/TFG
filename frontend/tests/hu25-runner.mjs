import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../node_modules/playwright/index.mjs";
import { createServer as createVite } from "../node_modules/vite/dist/node/index.js";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../../backend/src/contrasena.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const evidence = fileURLToPath(new URL("../../.agent-evidence/", import.meta.url));
await mkdir(evidence, { recursive: true });
const frontend = join(root, "frontend");
const host = "127.0.0.1";
const mongoPort = 27018;
const replicaSet = "bmvisionHU21";
const runId = randomUUID().replaceAll("-", "");
const dbName = `bmvision_hu25_${runId}`;
const password = "Hu25-PruebaFicticia-2026!";
const mongoPath = process.env.BMVISION_HU25_MONGOD
  ?? join(process.env.ProgramFiles ?? "C:\\Program Files", "MongoDB", "Server", "8.0", "bin", "mongod.exe");
const mongoData = join(evidence, `mongo-hu25-${runId}`);
const mongoLog = join(evidence, `mongo-hu25-${runId}.log`);
const resultPath = join(evidence, "informe-playwright-hu25.md");
const logPath = join(evidence, `hu25-playwright-${runId}.log`);
const capturePath = join(evidence, "capturas");
const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient, ObjectId } = requireBackend("mongodb");
const directClient = new MongoClient(`mongodb://${host}:${mongoPort}/?directConnection=true&serverSelectionTimeoutMS=5000`);
const client = new MongoClient(`mongodb://localhost:${mongoPort}/?replicaSet=${replicaSet}&serverSelectionTimeoutMS=5000`);
const options = new Set(process.argv.slice(2));
const capturesOnly = options.has("--captures-only");
const onlyArgument = [...options].find((item) => item.startsWith("--only="));
const selected = onlyArgument ? new Set(onlyArgument.slice("--only=".length).split(",")) : null;
const outcomes = [];
const logLines = [];
let mongo;
let backend;
let vite;
let repo;
let browser;
let baseOwnsData = false;
let fixture;

function log(level, ...values) {
  const message = values.map((value) => value instanceof Error ? value.stack ?? value.message : String(value)).join(" ");
  logLines.push(`${new Date().toISOString()} ${level} ${message}`);
  (level === "ERROR" ? console.error : console.log)(...values);
}

function origin(server) {
  const address = server?.address();
  assert.ok(address && typeof address !== "string", "El servidor HTTP no está disponible.");
  assert.equal(address.address, host);
  return `http://${host}:${address.port}`;
}

async function listen(server) {
  const ready = once(server, "listening");
  server.listen(0, host);
  await ready;
}

async function closeHttp(server) {
  if (!server?.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function assertPortFree() {
  const probe = createServer();
  try {
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(mongoPort, host, resolve);
    });
  } catch (error) {
    if (error.code === "EADDRINUSE") throw new Error("Puerto 27018 ocupado; se cancela antes de conectar con cualquier MongoDB activo.");
    throw error;
  } finally {
    if (probe.listening) await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  }
}

async function startReplicaSet() {
  await assertPortFree();
  await mkdir(mongoData, { recursive: true });
  mongo = spawn(mongoPath, [
    "--replSet", replicaSet, "--bind_ip", `${host},::1`, "--port", String(mongoPort),
    "--dbpath", mongoData, "--logpath", mongoLog,
  ], { windowsHide: true, stdio: "ignore" });
  const spawnError = new Promise((_, reject) => mongo.once("error", reject));
  const connectDirect = directClient.connect();
  await Promise.race([connectDirect, spawnError]);
  const admin = directClient.db("admin");
  const current = await admin.command({ hello: 1 });
  assert.equal(current.setName, undefined, "El puerto libre no debe resolver a un MongoDB ya configurado.");
  await admin.command({ replSetInitiate: { _id: replicaSet, members: [{ _id: 0, host: `localhost:${mongoPort}` }] } });

  await client.connect();
  const deadline = Date.now() + 30_000;
  let state;
  while (Date.now() < deadline) {
    state = await client.db("admin").command({ hello: 1 });
    if (state.setName === replicaSet && state.isWritablePrimary === true) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`MongoDB replica set no llegó a PRIMARY: ${JSON.stringify(state)}`);
}

async function seedUser(name, email, role = "USER") {
  await repo.crearUsuario({ nombre: name, correo: email, hashContrasena: await crearHashContrasena(password) });
  const record = await client.db(dbName).collection("usuarios").findOne({ correo: email.toLowerCase() }, { projection: { _id: 1 } });
  assert.ok(record, `No se creó el usuario ficticio ${email}.`);
  if (role === "ADMIN") {
    const updated = await client.db(dbName).collection("usuarios").updateOne({ _id: record._id }, { $set: { rol: "ADMIN" } });
    assert.equal(updated.modifiedCount, 1);
  }
  return { id: record._id.toHexString(), nombre: name, correo: email, rol: role };
}

async function startFixture() {
  repo = await conectarUsuarios({ uri: `mongodb://localhost:${mongoPort}/?replicaSet=${replicaSet}`, nombreBase: dbName });
  const sessions = await repo.conectarSesiones();
  const parties = await repo.conectarPartidos();
  const database = client.db(dbName);
  baseOwnsData = true;

  const longName = "Nombre de usuario ficticio extremadamente largo para verificar ajuste de celdas en resoluciones reducidas";
  const longEmail = `correo.usuario.con.direccion.muy.larga.${runId}@ejemplo-pruebas-ficticias.test`;
  const adminUser = await seedUser("Administración ficticia HU-25", `admin.hu25.${runId}@example.test`, "ADMIN");
  const longUser = await seedUser(longName, longEmail);
  await seedUser("Usuario de prueba para búsqueda", `busqueda.${runId}@example.test`);

  const ownerId = new ObjectId(adminUser.id);
  const matches = [
    { equipoLocal: "BMVISION Norte con denominación excepcionalmente larga para probar tarjetas", equipoVisitante: "Visitantes ficticios de demostración responsiva", fecha: "2026-04-04", ubicacion: "Pabellón ficticio Norte con ubicación extensa para comprobar el ajuste", marcador: { local: 28, visitante: 24 } },
    { equipoLocal: "Club de prueba", equipoVisitante: "Atlético ficticio", fecha: "2026-03-20", ubicacion: "Pabellón ficticio B", marcador: { local: 19, visitante: 19 } },
    { equipoLocal: "Equipo ficticio 2026", equipoVisitante: "BMVISION Sur", fecha: "2026-02-14", ubicacion: "Cancha ficticia C", marcador: { local: 31, visitante: 27 } },
  ];
  await database.collection("partidos").insertMany(matches.map((match) => ({ ...match, idUsuario: ownerId, fechaRegistro: new Date() })));

  backend = createHttpServer((_request, response) => {
    if (!fixture?.app) response.writeHead(503).end("App aún no está lista.");
    else fixture.app(_request, response);
  });
  await listen(backend);
  const backendUrl = origin(backend);
  vite = await createVite({
    configLoader: "native",
    configFile: join(frontend, "vite.config.ts"),
    root: frontend,
    clearScreen: false,
    logLevel: "silent",
    server: {
      host,
      port: 0,
      strictPort: true,
      hmr: false,
      proxy: { "^/api/v1(?:[/?]|$)": backendUrl },
    },
  });
  await vite.listen();
  const appUrl = origin(vite.httpServer);
  const authentication = leerConfiguracionAutenticacion({
    NODE_ENV: "test",
    AUTH_ORIGEN: appUrl,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
    AUTH_JWT_ISSUER: `hu25-${runId}`,
    AUTH_JWT_AUDIENCE: `hu25-${runId}`,
  }, host);
  fixture = {
    app: crearApp({ crearUsuario: repo.crearUsuario, autenticacion: { configuracion: authentication, sesiones: sessions, usuarios: repo }, partidos: parties }),
    url: appUrl,
    adminUser,
    longUser,
    matches,
  };
}

async function login(page) {
  await page.goto(`${fixture.url}/login`);
  await page.getByLabel("Correo electrónico", { exact: true }).fill(fixture.adminUser.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/app");
  await page.getByRole("heading", { name: "Panel principal", exact: true }).waitFor();
}

async function newPage(viewport = { width: 1440, height: 1000 }) {
  const page = await browser.newPage({ viewport, locale: "es-ES", reducedMotion: "reduce" });
  await login(page);
  return page;
}

async function checkOverflow(page, label) {
  const measures = await page.evaluate(() => {
    const selectors = ["html", "body", ".panel-layout", ".panel-contenido", ".panel-header", ".panel-main", ".panel-pagina", ".mis-partidos-seccion", ".mis-partidos-lista", ".mis-partidos-tarjeta", ".gestion-usuarios-tabla-contenedor", ".gestion-usuarios-tabla", ".gestion-usuarios-tabla th", ".gestion-usuarios-tabla td"];
    return selectors.flatMap((selector) => [...document.querySelectorAll(selector)].map((element) => ({
      selector,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
    })));
  });
  for (const measure of measures) {
    assert.ok(measure.scrollWidth <= measure.clientWidth + 1, `${label}: ${measure.selector} desborda (${measure.scrollWidth}/${measure.clientWidth}).`);
    assert.ok(measure.left >= -1 && measure.right <= page.viewportSize().width + 1, `${label}: ${measure.selector} queda fuera del viewport (${measure.left}-${measure.right}).`);
  }
  const menu = page.getByRole("button", { name: "Abrir navegación", exact: true });
  if (page.viewportSize().width <= 760) assert.equal(await menu.isVisible(), true, `${label}: botón de menú móvil no visible.`);
  else {
    await page.locator(".panel-sidebar").isVisible();
    const sidebarBounds = await page.locator(".panel-sidebar").evaluate((element) => ({ left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right }));
    assert.ok(sidebarBounds.left >= -1 && sidebarBounds.right <= page.viewportSize().width + 1, `${label}: sidebar fuera de viewport.`);
  }
  assert.equal(await page.getByRole("button", { name: "Cerrar sesión", exact: true }).isVisible(), true, `${label}: botón de cabecera no visible.`);
  return measures;
}

async function runCase(id, title, action) {
  if (selected && !selected.has(id)) return;
  const started = Date.now();
  try {
    const detail = await action();
    outcomes.push({ id, title, status: "aprobado", exitCode: 0, milliseconds: Date.now() - started, detail: detail ?? "Criterios cumplidos." });
    log("INFO", `APROBADO ${id} — ${title}`);
  } catch (error) {
    outcomes.push({ id, title, status: "intento fallido", exitCode: 1, milliseconds: Date.now() - started, detail: error instanceof Error ? error.stack ?? error.message : String(error) });
    log("ERROR", `FALLÓ ${id} — ${title}: ${outcomes.at(-1).detail}`);
  }
}

async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(capturePath, name), fullPage: true, animations: "disabled" });
}

async function runCaptures() {
  await mkdir(capturePath, { recursive: true });
  const page = await newPage({ width: 1920, height: 1080 });
  await page.getByText(fixture.matches[0].equipoLocal, { exact: true }).waitFor();
  await capture(page, "01-panel-principal-escritorio.png");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${fixture.url}/app/partidos`);
  await page.getByRole("heading", { name: "Mis partidos", exact: true }).waitFor();
  await page.getByText(fixture.matches[0].equipoLocal, { exact: true }).waitFor();
  await capture(page, "02-gestion-partidos-escritorio.png");
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${fixture.url}/app/usuarios`);
  await page.getByRole("heading", { name: "Gestión de usuarios", exact: true }).waitFor();
  await page.getByText(fixture.longUser.correo, { exact: true }).waitFor();
  await capture(page, "03-gestion-usuarios-escritorio.png");
  await page.goto(`${fixture.url}/app/usuarios/nuevo`);
  await page.getByRole("heading", { name: "Crear usuario", exact: true }).waitFor();
  await capture(page, "04-formulario-crear-usuario.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${fixture.url}/app/usuarios`);
  await page.getByText(fixture.longUser.correo, { exact: true }).waitFor();
  await capture(page, "05-vista-movil-usuarios.png");
  await page.goto(`${fixture.url}/app/partidos`);
  await page.getByRole("heading", { name: "Mis partidos", exact: true }).waitFor();
  await page.getByText(fixture.matches[0].equipoLocal, { exact: true }).waitFor();
  await capture(page, "06-vista-movil-partidos.png");
  await page.close();
  log("INFO", "Capturas HU-25 actualizadas con partidos múltiples, texto largo y tarjeta de partido en móvil.");
}

async function runBattery() {
  await runCase("HU25-01", "layout adaptable y ausencia de desbordamientos", async () => {
    const page = await newPage({ width: 1920, height: 1080 });
    const layouts = [];
    const screens = [
      ["/app", "Panel principal"],
      ["/app/partidos", "Mis partidos"],
      ["/app/usuarios", "Gestión de usuarios"],
      ["/app/usuarios/nuevo", "Crear usuario"],
      ["/app/partidos/nuevo", "Registrar partido"],
    ];
    for (const width of [1920, 1440, 1280, 1024, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      for (const [path, heading] of screens) {
        await page.goto(`${fixture.url}${path}`);
        await page.getByRole("heading", { name: heading, exact: true }).waitFor();
        const measurements = await checkOverflow(page, `${width}px ${path}`);
        if (path === "/app" || path === "/app/partidos") {
          await assertCount(page.locator(".mis-partidos-tarjeta"), 3);
        }
        layouts.push({ width, path, measurements });
      }
    }
    const zoomContexts = [];
    for (const [zoomPercent, cssViewportWidth] of [[100, 1280], [125, 1024], [150, 853], [200, 640]]) {
      await page.setViewportSize({ width: cssViewportWidth, height: cssViewportWidth <= 760 ? 844 : 1000 });
      await page.goto(`${fixture.url}/app`);
      await page.getByRole("heading", { name: "Panel principal", exact: true }).waitFor();
      await checkOverflow(page, `zoom ${zoomPercent}% (viewport CSS ${cssViewportWidth}px)`);
      await assertCount(page.locator(".mis-partidos-tarjeta"), 3);
      zoomContexts.push(`${zoomPercent}%→${cssViewportWidth}px CSS`);
    }
    await page.close();
    return `Validado en panel, partidos, usuarios y formularios a 1920, 1440, 1280, 1024 y 390 px; zoom simulado por viewport CSS ${zoomContexts.join(", ")}; ${layouts.flatMap(({ measurements }) => measurements).length} medidas.`;
  });

  await runCase("HU25-02", "partidos, filtros y acciones existentes", async () => {
    const page = await newPage();
    await page.getByRole("link", { name: "Mis partidos", exact: true }).click();
    await page.getByRole("heading", { name: "Mis partidos", exact: true }).waitFor();
    await assertCount(page.locator(".mis-partidos-tarjeta"), 3);
    const search = page.getByLabel("Buscar partidos por equipo", { exact: true });
    await search.fill("Atlético ficticio");
    await assertCount(page.locator(".mis-partidos-tarjeta"), 1);
    await page.getByRole("button", { name: "Limpiar filtros", exact: true }).click();
    await assertCount(page.locator(".mis-partidos-tarjeta"), 3);
    await page.close();
    return "Búsqueda redujo los resultados a uno y limpiar filtros restauró los tres partidos ficticios.";
  });

  await runCase("HU25-03", "usuarios, búsqueda, texto largo y detalle", async () => {
    const page = await newPage();
    await page.goto(`${fixture.url}/app/usuarios`);
    await page.getByText(fixture.longUser.correo, { exact: true }).waitFor();
    const search = page.getByLabel("Buscar usuarios por nombre o correo", { exact: true });
    await search.fill(fixture.longUser.correo);
    await assertCount(page.locator(".gestion-usuarios-tabla tbody tr"), 1);
    await page.getByRole("link", { name: fixture.longUser.nombre, exact: true }).click();
    await page.getByRole("heading", { name: "Detalle de usuario", exact: true }).waitFor();
    await page.getByText(fixture.longUser.correo, { exact: true }).waitFor();
    await page.getByRole("link", { name: /Volver al listado de usuarios/ }).click();
    await page.getByRole("heading", { name: "Gestión de usuarios", exact: true }).waitFor();
    await page.close();
    return "La búsqueda por correo largo abrió el detalle y permitió volver al listado.";
  });

  await runCase("HU25-04", "validación y acciones principales de formularios", async () => {
    const page = await newPage();
    await page.goto(`${fixture.url}/app/usuarios/nuevo`);
    await page.getByRole("heading", { name: "Crear usuario", exact: true }).waitFor();
    await page.getByRole("link", { name: "Cancelar", exact: true }).waitFor({ state: "visible" });
    assert.equal(await page.locator(".crear-usuario form").evaluate((form) => form.noValidate), true, "El formulario de usuario debe entregar la validación a su comportamiento React.");
    await page.getByRole("button", { name: "Crear usuario", exact: true }).click();
    for (const label of ["Nombre", "Correo electrónico", "Contraseña", "Confirma la contraseña"]) {
      await assertAccessibleFieldError(page, page.getByLabel(label, { exact: true }), "crear-usuario-error-campo");
    }
    assert.equal(await page.locator(".crear-usuario-error[role='alert']").count(), 0, "Crear usuario no debe mostrar un resumen general para errores de campo.");
    await page.getByLabel("Nombre", { exact: true }).fill("Cuenta ficticia creada en HU-25");
    const newEmail = `creada.${runId}@example.test`;
    await page.getByLabel("Correo electrónico", { exact: true }).fill(newEmail);
    await page.getByLabel("Contraseña", { exact: true }).fill(password);
    await page.getByLabel("Confirma la contraseña", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Crear usuario", exact: true }).click();
    const confirmacionUsuario = page.locator(".crear-usuario .panel-tarjeta[role='status']");
    await confirmacionUsuario.getByRole("heading", { name: "Usuario creado", exact: true }).waitFor();
    await confirmacionUsuario.getByRole("link", { name: "Volver al listado de usuarios", exact: true }).click();
    await page.goto(`${fixture.url}/app/partidos/nuevo`);
    await page.getByRole("heading", { name: "Registrar partido", exact: true }).waitFor();
    await page.getByRole("button", { name: "Cancelar", exact: true }).waitFor({ state: "visible" });
    assert.equal(await page.locator(".partido-formulario").evaluate((form) => form.noValidate), true, "El formulario de partido debe entregar la validación a su comportamiento React.");
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    const resumenPartido = page.locator(".partido-mensaje-error[role='alert']");
    await resumenPartido.waitFor({ state: "visible" });
    assert.ok((await resumenPartido.innerText()).trim().length > 0, "El resumen de errores del partido debe tener contenido legible.");
    for (const label of ["Equipo local", "Equipo visitante", "Fecha del partido"]) {
      await assertAccessibleFieldError(page, page.getByLabel(label, { exact: true }), "partido-error-campo");
    }
    await page.getByLabel("Equipo local", { exact: true }).fill("BMVISION local ficticio desde Playwright con nombre largo");
    await page.getByLabel("Equipo visitante", { exact: true }).fill("Equipo visitante ficticio");
    await page.getByLabel("Fecha del partido", { exact: true }).fill("2026-06-15");
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    await page.getByRole("heading", { name: "Partido registrado", exact: true }).waitFor();
    await page.close();
    return "Validación vacía y envío válido confirmados para usuario y partido; todos los datos pertenecen a la base efímera.";
  });

  await runCase("HU25-05", "móvil, tarjetas, tabla, cabecera y menú", async () => {
    const page = await newPage({ width: 1920, height: 1080 });
    for (const [width, expectedRows] of [[1920, 1], [1440, 2], [1280, 2], [1024, 3], [390, 3]]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.goto(`${fixture.url}/app/partidos`);
      await page.getByRole("heading", { name: "Mis partidos", exact: true }).waitFor();
      await assertCount(page.locator(".mis-partidos-tarjeta"), 3);
      const rowCount = await page.locator(".mis-partidos-tarjeta").evaluateAll((cards) => new Set(cards.map((card) => Math.round(card.getBoundingClientRect().top))).size);
      assert.equal(rowCount, expectedRows, `${width}px debe distribuir las tres tarjetas en ${expectedRows} fila(s), observadas ${rowCount}.`);
      await checkOverflow(page, `partidos ${width}px`);
    }
    await page.goto(`${fixture.url}/app/usuarios`);
    await page.getByText(fixture.longUser.nombre, { exact: true }).waitFor();
    await page.getByText(fixture.longUser.correo, { exact: true }).waitFor();
    await checkOverflow(page, "usuarios móvil");
    const menuButton = page.getByRole("button", { name: "Abrir navegación", exact: true });
    await menuButton.click();
    await page.getByRole("navigation", { name: "Secciones de la plataforma" }).getByRole("link", { name: "Usuarios", exact: true }).waitFor();
    const menuEdges = await page.locator("#panel-sidebar").evaluate((element) => ({ left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right, width: element.scrollWidth, client: element.clientWidth }));
    assert.ok(menuEdges.left >= 0 && menuEdges.right <= 390 && menuEdges.width <= menuEdges.client + 1, `Menú móvil fuera de ancho: ${JSON.stringify(menuEdges)}`);
    await page.close();
    return "390 px: tres columnas de usuario visibles, texto largo ajustado, página sin scroll horizontal y menú completo en viewport.";
  });

  await runCase("HU25-06", "teclado, foco visible y menú móvil", async () => {
    const page = await newPage({ width: 1280, height: 900 });
    await page.keyboard.press("Tab");
    const focusStyle = await page.evaluate(() => {
      const active = document.activeElement;
      const style = active ? getComputedStyle(active) : null;
      return style ? { tag: active.tagName, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth } : null;
    });
    assert.ok(focusStyle && focusStyle.outlineStyle !== "none" && parseFloat(focusStyle.outlineWidth) >= 2, `Foco no visible: ${JSON.stringify(focusStyle)}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${fixture.url}/app`);
    await page.getByRole("heading", { name: "Panel principal", exact: true }).waitFor();
    const menuButton = page.locator(".panel-menu-movil");
    await menuButton.waitFor({ state: "visible" });
    assert.equal(await menuButton.getAttribute("aria-label"), "Abrir navegación");
    assert.equal(await menuButton.getAttribute("aria-expanded"), "false");
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.keyboard.press("Tab");
    assert.equal(await menuButton.evaluate((element) => element === document.activeElement), true, "El menú móvil no aparece en el recorrido de teclado.");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const button = document.querySelector(".panel-menu-movil");
      return button?.getAttribute("aria-label") === "Cerrar navegación" && button.getAttribute("aria-expanded") === "true";
    });
    assert.equal(await menuButton.getAttribute("aria-label"), "Cerrar navegación", "El control de menú debe anunciar la acción de cierre cuando está abierto.");
    assert.equal(await menuButton.getAttribute("aria-expanded"), "true");
    const navegacion = page.getByRole("navigation", { name: "Secciones de la plataforma", exact: true });
    const enlacePanel = navegacion.getByRole("link", { name: "Panel principal", exact: true });
    await enlacePanel.waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const link = document.querySelector("#panel-sidebar .panel-navegacion a");
      return link !== null && document.activeElement === link;
    });
    assert.equal(await enlacePanel.evaluate((element) => element === document.activeElement), true, "Al abrir el menú, el foco debe pasar a la navegación.");
    const overlayClose = page.locator(".panel-fondo-movil");
    await overlayClose.waitFor({ state: "visible" });
    assert.equal(await overlayClose.getAttribute("aria-label"), "Cerrar navegación", "El fondo interactivo debe ofrecer el cierre del menú.");
    assert.equal(await page.getByRole("button", { name: "Cerrar navegación", exact: true }).count(), 2, "Deben estar presentes los dos controles de cierre: botón del menú y fondo interactivo.");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => {
      const button = document.querySelector(".panel-menu-movil");
      return button?.getAttribute("aria-label") === "Abrir navegación" && button.getAttribute("aria-expanded") === "false";
    });
    assert.equal(await page.getByRole("button", { name: "Abrir navegación", exact: true }).count(), 1, "El botón del menú debe volver a anunciar que está cerrado.");
    assert.equal(await overlayClose.count(), 0, "El fondo de cierre debe desaparecer al cerrar el menú.");
    assert.equal(await menuButton.getAttribute("aria-expanded"), "false");
    await page.waitForFunction(() => document.activeElement === document.querySelector(".panel-menu-movil"));
    assert.equal(await menuButton.evaluate((element) => element === document.activeElement), true, "Escape no devuelve el foco al botón del menú.");
    await page.close();
    return "Tab detectó foco con outline visible; Enter abrió el menú y Escape lo cerró devolviendo el foco.";
  });
}

async function assertAccessibleFieldError(page, field, errorClass) {
  await page.waitForFunction(({ id }) => document.getElementById(id)?.getAttribute("aria-invalid") === "true", { id: await field.getAttribute("id") });
  assert.equal(await field.getAttribute("aria-invalid"), "true", "El campo inválido debe exponer aria-invalid=true.");
  const describedBy = (await field.getAttribute("aria-describedby"))?.split(/\s+/).filter(Boolean) ?? [];
  const errorIds = [];
  for (const id of describedBy) {
    const error = page.locator(`[id="${id}"]`);
    if (await error.count() && (await error.getAttribute("class"))?.split(/\s+/).includes(errorClass)) errorIds.push(id);
  }
  assert.ok(errorIds.length > 0, "El campo debe asociar el mensaje de error mediante aria-describedby.");
  const message = page.locator(`[id="${errorIds[0]}"]`);
  await message.waitFor({ state: "visible" });
  assert.ok((await message.innerText()).trim().length > 0, "El mensaje asociado al campo debe tener contenido legible.");
}

async function assertCount(locator, count) {
  const deadline = Date.now() + 5_000;
  let actual = -1;
  while (Date.now() < deadline) {
    actual = await locator.count();
    if (actual === count) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(actual, count);
}

async function writeReport(exitCode) {
  const stamp = new Date().toISOString();
  const lines = [
    "# Informe automatizado HU-25",
    "",
    `- Fecha: ${stamp}`,
    `- Modo: ${capturesOnly ? "capturas preliminares" : "batería automatizada Playwright"}`,
    "- Navegador: Chromium.",
    `- MongoDB: replica set aislado ${replicaSet}; caso de base ${dbName}; PRIMARY confirmado antes de iniciar Express/Vite.`,
    `- Código de salida del lanzador: ${exitCode}.`,
    `- Log completo: ${logPath}.`,
    "",
    "| ID | Estado | Código | Duración | Observación |",
    "|---|---|---:|---:|---|",
    ...outcomes.map((item) => `| ${item.id} | ${item.status} | ${item.exitCode} | ${item.milliseconds} ms | ${item.detail.replace(/\u001b\[[0-9;]*m/g, "").replace(/\r?\n/g, " ").replaceAll("|", "\\|")} |`),
  ];
  const previous = await readFile(resultPath, "utf8").catch(() => "");
  await writeFile(resultPath, `${previous}${previous ? "\n" : ""}${lines.join("\n")}\n`, "utf8");
}

let exitCode = 0;
try {
  await startReplicaSet();
  const primary = await client.db("admin").command({ hello: 1 });
  assert.equal(primary.setName, replicaSet);
  assert.equal(primary.isWritablePrimary, true);
  log("INFO", `MongoDB preflight: ${primary.setName}, PRIMARY.`);
  await startFixture();
  browser = await chromium.launch({ headless: true });
  if (capturesOnly) await runCaptures();
  else await runBattery();
  if (outcomes.some((item) => item.status !== "aprobado")) exitCode = 1;
} catch (error) {
  exitCode = 1;
  outcomes.push({ id: "SETUP", title: "arranque del entorno", status: "diagnóstico", exitCode: 1, milliseconds: 0, detail: error instanceof Error ? error.stack ?? error.message : String(error) });
  log("ERROR", error);
} finally {
  await browser?.close().catch(() => {});
  if (vite) await vite.close().catch((error) => log("ERROR", "Vite close:", error));
  await closeHttp(backend).catch((error) => log("ERROR", "Express close:", error));
  if (repo) await repo.cerrar().catch((error) => log("ERROR", "Repository close:", error));
  if (baseOwnsData) await client.db(dbName).dropDatabase().catch((error) => log("ERROR", "Fixture cleanup:", error));
  await client.close().catch(() => {});
  await directClient.close().catch(() => {});
  if (mongo && mongo.exitCode === null) {
    mongo.kill();
    await once(mongo, "exit").catch(() => {});
  }
  await writeReport(exitCode).catch((error) => log("ERROR", "Report write:", error));
  await writeFile(logPath, `${logLines.join("\n")}\n`, "utf8").catch((error) => console.error("Log write:", error));
}
process.exitCode = exitCode;
