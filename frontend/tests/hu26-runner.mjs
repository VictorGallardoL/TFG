import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../node_modules/playwright/index.mjs";
import { createServer as createVite } from "../node_modules/vite/dist/node/index.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const frontend = join(root, "frontend");
const evidence = fileURLToPath(new URL("../../.agent-evidence/", import.meta.url));
const fixtureDirectory = join(frontend, "tests", "fixtures");
const host = "127.0.0.1";
const port = 0;
const idA = "000000000000000000000001";
const idB = "000000000000000000000002";
const sizeLimit = 8 * 1024 ** 3;
const runId = randomUUID();
const logPath = join(evidence, `hu26-runner-${runId}.log`);
const reportPath = join(evidence, `informe-hu26-${runId}.md`);
const failuresPath = join(evidence, "hu26-fallidos.txt");
const failureCaptures = join(evidence, "hu26-fallos");
const outcomes = [];
const logLines = [];
let server;
let appUrl;
let browser;
let exitCode = 0;

function fixtureDescriptor(bytes, name, mimeType, virtualSize = bytes.length) {
  if (!Buffer.isBuffer(bytes)) throw new TypeError("Los bytes de fixture deben ser un Buffer.");
  if (!Number.isSafeInteger(virtualSize) || virtualSize < 0) throw new RangeError("El tamaño virtual no es válido.");
  return Object.freeze({ bytes, name, mimeType, virtualSize });
}

function parseArguments(args, failedIds = []) {
  if (args.length === 0) return { mode: "all", ids: CASES.map(({ id }) => id) };
  if (args.length === 1 && args[0] === "--list") return { mode: "list", ids: CASES.map(({ id }) => id) };
  if (args.length === 1 && args[0] === "--help") return { mode: "help", ids: [] };
  if (args.length === 1 && args[0] === "--retry-failed") {
    const ids = [...new Set(failedIds)];
    const unknown = ids.filter((id) => !CASES.some((testCase) => testCase.id === id));
    if (unknown.length) throw new Error(`El registro de fallos contiene IDs desconocidos: ${unknown.join(", ")}`);
    return { mode: "retry-failed", ids };
  }
  if (args.length === 1 && args[0].startsWith("--only=")) {
    const rawIds = args[0].slice("--only=".length).split(",").map((id) => id.trim());
    if (rawIds.some((id) => !id)) throw new Error("--only requiere uno o más IDs separados por comas.");
    if (new Set(rawIds).size !== rawIds.length) throw new Error("--only no admite IDs repetidos.");
    const unknown = rawIds.filter((id) => !CASES.some((testCase) => testCase.id === id));
    if (unknown.length) throw new Error(`IDs de caso desconocidos: ${unknown.join(", ")}`);
    return { mode: "only", ids: rawIds };
  }
  throw new Error("Argumentos inválidos. Usa --list, --only=ID[,ID] o --retry-failed.");
}

function makeParty(id, account) {
  const isB = id === idB;
  const local = account === "cuenta-b"
    ? "Equipo de cuenta B"
    : isB ? "Equipo local B" : "BM Ciudad Real";
  return {
    id,
    equipoLocal: local,
    equipoVisitante: isB ? "Club Balonmano Visitante B" : "Club Balonmano Norte",
    fecha: "2026-04-04",
    ubicacion: "Pabellón de prueba",
    marcador: { local: 27, visitante: 24 },
  };
}

function log(level, message) {
  const line = `${new Date().toISOString()} ${level} ${message}`;
  logLines.push(line);
  (level === "ERROR" ? console.error : console.log)(line);
}

function reply(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  });
}

const CASES = [
  {
    id: "HU26-U01",
    title: "argumentos del lanzador y repetición selectiva",
    browser: false,
    async run() {
      assert.deepEqual(parseArguments([]).ids, CASES.map(({ id }) => id));
      assert.equal(parseArguments(["--list"]).mode, "list");
      assert.deepEqual(parseArguments(["--only=HU26-U01,HU26-E03"]).ids, ["HU26-U01", "HU26-E03"]);
      assert.deepEqual(parseArguments(["--retry-failed"], ["HU26-E03", "HU26-U01", "HU26-E03"]).ids, ["HU26-E03", "HU26-U01"]);
      assert.deepEqual(parseArguments(["--retry-failed"], []).ids, []);
      assert.throws(() => parseArguments(["--only=HU26-E99"]), /desconocidos/);
      assert.throws(() => parseArguments(["--only=HU26-E01,HU26-E01"]), /repetidos/);
      assert.throws(() => parseArguments(["--only=HU26-E01", "--retry-failed"]), /Argumentos inválidos/);
    },
  },
  {
    id: "HU26-U02",
    title: "fixtures pequeños deterministas y tamaño virtual",
    browser: false,
    async run(env) {
      const mp4 = fixtureDescriptor(env.mp4, "hu26-sintetico.mp4", "video/mp4");
      const webm = fixtureDescriptor(env.webm, "hu26-sintetico.webm", "video/webm");
      assert.ok(mp4.bytes.length < 64 * 1024 && webm.bytes.length < 64 * 1024);
      assert.equal(mp4.bytes.subarray(4, 8).toString("ascii"), "ftyp");
      assert.equal(webm.bytes.subarray(0, 4).toString("hex"), "1a45dfa3");
      assert.equal(createHash("sha256").update(mp4.bytes).digest("hex"), "a2791536f599d1be9090fdeabb9466d10f65c586be0044d127b0fe80c6609e8b");
      assert.equal(createHash("sha256").update(webm.bytes).digest("hex"), "1a88415064be5b24ea820f3d7335ca8a19603f338f64dcbfa75d6f14eff9cc71");
      for (const virtualSize of [0, sizeLimit, sizeLimit + 1]) {
        const descriptor = fixtureDescriptor(mp4.bytes, "limite.mp4", "video/mp4", virtualSize);
        assert.equal(descriptor.virtualSize, virtualSize);
        assert.equal(descriptor.bytes.length, mp4.bytes.length);
      }
    },
  },
  {
    id: "HU26-E01",
    title: "MP4 y WebM válidos, previsualización y privacidad local",
    browser: true,
    async run({ page, state, mp4, webm }) {
      await emptyState(page);
      const input = page.locator("#video-partido-archivo");
      for (const file of [
        { name: "partido-sintetico.mp4", mimeType: "video/mp4", buffer: mp4 },
        { name: "partido-sintetico.webm", mimeType: "video/webm", buffer: webm },
      ]) {
        await input.setInputFiles(file);
        await page.locator(".video-partido-metadatos").waitFor({ state: "visible", timeout: 20_000 });
        await page.getByText(file.name, { exact: true }).waitFor({ state: "visible" });
        const displayedMetadata = await page.locator(".video-partido-metadatos dd").allInnerTexts();
        assert.equal(displayedMetadata[0], file.name);
        assert.match(displayedMetadata[1] ?? "", /^\d+(?:\.\d+)? (?:KB|MB|GB)$/);
        assert.match(displayedMetadata[2] ?? "", /^\d+:\d{2}$/);
        const player = page.locator("video.video-partido-reproductor");
        assert.equal(await player.count(), 1);
        assert.equal(await player.getAttribute("controls"), "");
        const media = await player.evaluate(async (element) => {
          element.muted = true;
          await element.play();
          const result = { duration: element.duration, width: element.videoWidth, height: element.videoHeight, playing: !element.paused };
          element.pause();
          return result;
        });
        assert.ok(Number.isFinite(media.duration) && media.duration > 0);
        assert.ok(media.width > 0 && media.height > 0 && media.playing);
        const reads = await page.evaluate(() => window.__hu26Reads);
        assert.deepEqual(reads, { arrayBuffer: 0, text: 0, stream: 0, fileReader: 0 });
      }
      assert.equal(state.requests.filter(({ method }) => method !== "GET").length, 0, "La previsualización no debe enviar una petición de escritura.");
      assert.equal(state.requests.some(({ url }) => url.includes("partido-sintetico")), false);
      assert.equal(state.requests.some(({ body }) => body && (body.includes("ftyp") || body.includes("webm"))), false);
    },
  },
  {
    id: "HU26-E02",
    title: "archivo vacío, extensión incompatible y MIME engañoso",
    browser: true,
    async run({ page, mp4 }) {
      const input = page.locator("#video-partido-archivo");
      const error = page.locator(".video-partido-error[role='alert']");
      const cases = [
        { name: "vacio.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(0), message: "vacío" },
        { name: "grabacion.mov", mimeType: "video/quicktime", buffer: mp4, message: "Formato no admitido" },
        { name: "falso.mp4", mimeType: "video/webm", buffer: mp4, message: "no coincide" },
      ];
      for (const file of cases) {
        await input.setInputFiles(file);
        await error.waitFor({ state: "visible", timeout: 5_000 });
        const expectedMessage = new RegExp(file.message.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        assert.match((await error.innerText()).toLowerCase(), expectedMessage);
        assert.equal(await page.locator("video.video-partido-reproductor").count(), 0);
        assert.equal(await page.locator(".video-partido-metadatos").count(), 0);
      }
    },
  },
  {
    id: "HU26-E03",
    title: "límite exacto de 8 GiB sin archivo grande",
    browser: true,
    async run({ page, mp4 }) {
      const input = page.locator("#video-partido-archivo");
      const dispatchVirtualFile = async (name, virtualSize) => page.evaluate(({ bytes, fileName, size, selector }) => {
        const file = new File([Uint8Array.from(bytes)], fileName, { type: "video/mp4" });
        Object.defineProperty(file, "size", { configurable: true, value: size });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const target = document.querySelector(selector);
        if (!(target instanceof HTMLInputElement)) throw new Error("No se encontró el selector de vídeo.");
        target.files = transfer.files;
        target.dispatchEvent(new Event("change", { bubbles: true }));
      }, { bytes: [...mp4], fileName: name, size: virtualSize, selector: "#video-partido-archivo" });

      const error = page.locator(".video-partido-error[role='alert']");
      await dispatchVirtualFile("tamano-cero.mp4", 0);
      await error.waitFor({ state: "visible" });
      assert.match((await error.innerText()).toLowerCase(), /vacío/);

      await dispatchVirtualFile("limite-exacto.mp4", sizeLimit);
      await page.locator(".video-partido-metadatos").waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await page.getByText("8.00 GB", { exact: true }).count(), 1);
      assert.equal(await error.count(), 0);

      await dispatchVirtualFile("limite-superado.mp4", sizeLimit + 1);
      await error.waitFor({ state: "visible" });
      assert.match(await error.innerText(), /supera el límite de 8 GiB/);
      assert.equal(await page.locator("video.video-partido-reproductor").count(), 0);
    },
  },
  {
    id: "HU26-E04",
    title: "contenido sintético corrupto pese a extensión y MIME admitidos",
    browser: true,
    async run({ page }) {
      const error = page.locator(".video-partido-error[role='alert']");
      await page.locator("#video-partido-archivo").setInputFiles({
        name: "corrupto-sintetico.webm",
        mimeType: "video/webm",
        buffer: Buffer.from("Fixture sintética corrupta; no contiene un contenedor WebM válido.", "utf8"),
      });
      await error.waitFor({ state: "visible", timeout: 20_000 });
      assert.match((await error.innerText()).toLowerCase(), /dañado|códec|reproducible|validación tardó/);
      assert.equal(await page.locator(".video-partido-metadatos").count(), 0);
    },
  },
  {
    id: "HU26-E05",
    title: "sustitución, retirada y liberación de Object URLs",
    browser: true,
    async run({ page, mp4 }) {
      const input = page.locator("#video-partido-archivo");
      await input.setInputFiles({ name: "primero.mp4", mimeType: "video/mp4", buffer: mp4 });
      await page.locator(".video-partido-metadatos").waitFor({ state: "visible", timeout: 20_000 });
      const firstUrl = await page.evaluate(() => window.__hu26Resources.created[0]);
      assert.ok(firstUrl?.startsWith("blob:"));

      await input.setInputFiles({ name: "segundo.mp4", mimeType: "video/mp4", buffer: mp4 });
      await page.getByText("segundo.mp4", { exact: true }).waitFor({ state: "visible" });
      const secondUrl = await page.evaluate(() => window.__hu26Resources.created.at(-1));
      assert.notEqual(secondUrl, firstUrl);
      assert.ok((await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), firstUrl)));

      await page.getByRole("button", { name: "Retirar vídeo", exact: true }).click();
      await page.locator(".video-partido-vacio").waitFor({ state: "visible" });
      assert.equal(await page.locator(".video-partido-metadatos").count(), 0);
      assert.ok(await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), secondUrl));

      await input.setInputFiles({ name: "segundo.mp4", mimeType: "video/mp4", buffer: mp4 });
      await page.locator(".video-partido-metadatos").waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await page.getByText("segundo.mp4", { exact: true }).count(), 1);
    },
  },
  {
    id: "HU26-E06",
    title: "validación asíncrona obsoleta no reemplaza el archivo nuevo",
    browser: true,
    initScript: () => {
      const originalPlay = HTMLMediaElement.prototype.play;
      let held = false;
      HTMLMediaElement.prototype.play = function playWithOneHeldProbe(...args) {
        if (!held && this.classList.contains("video-partido-sonda")) {
          held = true;
          return new Promise((resolve) => { window.__hu26ResolveFirstPlay = resolve; });
        }
        return originalPlay.apply(this, args);
      };
    },
    async run({ page, mp4 }) {
      const input = page.locator("#video-partido-archivo");
      await input.setInputFiles({ name: "validacion-antigua.mp4", mimeType: "video/mp4", buffer: mp4 });
      await page.waitForFunction(() => typeof window.__hu26ResolveFirstPlay === "function", null, { timeout: 10_000 });
      const oldUrl = await page.evaluate(() => window.__hu26Resources.created[0]);
      await input.setInputFiles({ name: "validacion-actual.mp4", mimeType: "video/mp4", buffer: mp4 });
      await page.getByText("validacion-actual.mp4", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
      await page.evaluate(() => window.__hu26ResolveFirstPlay());
      await page.getByText("validacion-actual.mp4", { exact: true }).waitFor({ state: "visible" });
      assert.equal(await page.getByText("validacion-antigua.mp4", { exact: true }).count(), 0);
      assert.ok(await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), oldUrl));
    },
  },
  {
    id: "HU26-E07",
    title: "aislamiento entre partidos, sesiones, recarga y cierre de sesión",
    browser: true,
    async run({ page, state, mp4 }) {
      const input = page.locator("#video-partido-archivo");
      const select = async (name) => {
        await input.setInputFiles({ name, mimeType: "video/mp4", buffer: mp4 });
        await page.getByText(name, { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
      };
      const empty = () => page.locator(".video-partido-vacio").waitFor({ state: "visible" });

      await select("partido-a.mp4");
      const firstUrl = await page.evaluate(() => window.__hu26Resources.created.at(-1));
      await navigateToParty(page, idB);
      await page.getByRole("heading", { name: "Equipo local B", exact: true }).waitFor({ state: "visible" });
      await empty();
      assert.ok(await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), firstUrl));
      assert.equal(await page.getByText("partido-a.mp4", { exact: true }).count(), 0);

      await select("sesion-a.mp4");
      const secondUrl = await page.evaluate(() => window.__hu26Resources.created.at(-1));
      state.account = "cuenta-b";
      state.unauthorizedOnce.add(idA);
      await navigateToParty(page, idA);
      await page.getByRole("heading", { name: "Equipo de cuenta B", exact: true }).waitFor({ state: "visible" });
      await empty();
      assert.ok(await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), secondUrl));

      await select("antes-de-recargar.mp4");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Detalle del partido", exact: true }).waitFor({ state: "visible" });
      await empty();
      assert.equal(await page.locator(".video-partido-metadatos").count(), 0);

      await select("antes-de-cerrar-sesion.mp4");
      const logoutUrl = await page.evaluate(() => window.__hu26Resources.created.at(-1));
      await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/", { timeout: 10_000 });
      assert.ok(await page.evaluate((url) => window.__hu26Resources.revoked.includes(url), logoutUrl));
      assert.equal(state.requests.some(({ url }) => url.includes(".mp4") || url.includes(".webm")), false);
    },
  },
  {
    id: "HU26-E08",
    title: "móvil 390 × 844, nombre largo, teclado y ausencia de desbordamiento",
    browser: true,
    viewport: { width: 390, height: 844 },
    async run({ page, mp4 }) {
      const longName = `${"video-de-partido-ficticio-con-nombre-muy-largo-".repeat(3)}final.mp4`;
      const input = page.locator("#video-partido-archivo");
      await input.setInputFiles({ name: longName, mimeType: "video/mp4", buffer: mp4 });
      await page.locator(".video-partido-metadatos").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByText(longName, { exact: true }).waitFor({ state: "visible" });
      assert.equal(await page.getByLabel("Sustituir vídeo", { exact: true }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Retirar vídeo", exact: true }).count(), 1);
      const geometry = await page.evaluate(() => {
        const selectors = ["html", ".video-partido", ".video-partido-contenido", ".video-partido-reproductor", ".video-partido-metadatos", ".video-partido-acciones"];
        return {
          viewport: document.documentElement.clientWidth,
          document: document.documentElement.scrollWidth,
          nodes: selectors.map((selector) => {
            const element = document.querySelector(selector);
            const rect = element?.getBoundingClientRect();
            return { selector, left: rect?.left ?? 0, right: rect?.right ?? 0, scroll: element?.scrollWidth ?? 0, client: element?.clientWidth ?? 0 };
          }),
        };
      });
      assert.equal(geometry.viewport, 390);
      assert.ok(geometry.document <= geometry.viewport, `Desbordamiento documental ${geometry.document}/${geometry.viewport}`);
      for (const node of geometry.nodes) {
        assert.ok(node.left >= -1 && node.right <= geometry.viewport + 1, `${node.selector} fuera del viewport: ${node.left}-${node.right}`);
        assert.ok(node.scroll <= node.client + 1, `${node.selector} desborda internamente: ${node.scroll}/${node.client}`);
      }

      await page.locator("body").click({ position: { x: 2, y: 2 } });
      let keyboardReachedInput = false;
      for (let index = 0; index < 30; index += 1) {
        await page.keyboard.press("Tab");
        if (await input.evaluate((element) => document.activeElement === element)) {
          keyboardReachedInput = true;
          break;
        }
      }
      assert.ok(keyboardReachedInput, "El selector debe poder alcanzarse con Tab.");
      const outline = await page.locator('label[for="video-partido-archivo"]').evaluate((element) => getComputedStyle(element).outlineStyle);
      assert.equal(outline, "solid");
      await page.getByRole("button", { name: "Retirar vídeo", exact: true }).focus();
      assert.equal(await page.getByRole("button", { name: "Retirar vídeo", exact: true }).evaluate((element) => element.tabIndex >= 0), true);
    },
  },
  {
    id: "HU26-E09",
    title: "regresión focalizada del detalle del partido",
    browser: true,
    async run({ page, state }) {
      await page.getByRole("heading", { name: "BM Ciudad Real", exact: true }).waitFor({ state: "visible" });
      await page.getByRole("heading", { name: "Club Balonmano Norte", exact: true }).waitFor({ state: "visible" });
      await page.locator('time[datetime="2026-04-04"]').waitFor({ state: "visible" });
      await page.getByText("Pabellón de prueba", { exact: true }).waitFor({ state: "visible" });
      assert.equal(await page.getByRole("link", { name: "Editar partido", exact: true }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Eliminar partido", exact: true }).count(), 1);
      await emptyState(page);
      assert.equal(state.requests.some(({ method, url }) => method !== "GET" && url.includes("/api/v1/partidos/")), false);
    },
  },
];

function installBrowserInstrumentation() {
  const reads = { arrayBuffer: 0, text: 0, stream: 0, fileReader: 0 };
  Object.defineProperty(window, "__hu26Reads", { configurable: false, value: reads });
  for (const method of ["arrayBuffer", "text", "stream"]) {
    const original = Blob.prototype[method];
    Blob.prototype[method] = function countBlobReads(...args) {
      reads[method] += 1;
      return original.apply(this, args);
    };
  }
  if (typeof FileReader !== "undefined") {
    for (const method of ["readAsArrayBuffer", "readAsBinaryString", "readAsDataURL", "readAsText"]) {
      const original = FileReader.prototype[method];
      FileReader.prototype[method] = function countFileReaderReads(...args) {
        reads.fileReader += 1;
        return original.apply(this, args);
      };
    }
  }
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  Object.defineProperty(window, "__hu26Resources", { configurable: false, value: { created: [], revoked: [] } });
  URL.createObjectURL = (blob) => {
    const url = create(blob);
    window.__hu26Resources.created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    window.__hu26Resources.revoked.push(url);
    revoke(url);
  };
}

async function startVite() {
  server = await createVite({
    configLoader: "native",
    configFile: join(frontend, "vite.config.ts"),
    root: frontend,
    clearScreen: false,
    logLevel: "silent",
    server: {
      host,
      port,
      strictPort: true,
      hmr: false,
    },
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string", "Vite no anunció una dirección HTTP válida.");
  assert.equal(address.address, host);
  appUrl = `http://${host}:${address.port}`;
}

async function openCasePage(testCase, env) {
  const state = {
    account: "cuenta-a",
    unauthorizedOnce: new Set(),
    requests: [],
  };
  const context = await browser.newContext({
    viewport: testCase.viewport ?? { width: 1280, height: 900 },
    locale: "es-ES",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  try {
    await context.addInitScript(installBrowserInstrumentation);
    if (testCase.initScript) await context.addInitScript(testCase.initScript);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      return url.origin === appUrl ? route.fallback() : route.abort("blockedbyclient");
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(15_000);
    page.on("request", (request) => state.requests.push({
      method: request.method(),
      url: request.url(),
      body: request.postData() ?? "",
    }));
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/api/v1/auth/sesion" && request.method() === "GET") {
        return reply(route, 200, { usuario: { id: state.account, rol: "USER" } });
      }
      if (url.pathname === "/api/v1/auth/logout" && request.method() === "POST") {
        return route.fulfill({ status: 204, body: "" });
      }
      const match = /^\/api\/v1\/partidos\/([a-f\d]{24})$/i.exec(url.pathname);
      if (match && request.method() === "GET") {
        const id = match[1].toLowerCase();
        if (id !== idA && id !== idB) return reply(route, 404, { mensaje: "No se encontró este partido." });
        if (state.unauthorizedOnce.delete(id)) return reply(route, 401, { mensaje: "Sesión ficticia caducada." });
        return reply(route, 200, makeParty(id, state.account));
      }
      return reply(route, 404, { mensaje: "Ruta de API no simulada por HU-26." });
    });
    await page.goto(`${appUrl}/app/partidos/${idA}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Detalle del partido", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("heading", { name: "Vídeo del partido", exact: true }).waitFor({ state: "visible" });
    return { page, context, state, mp4: env.mp4, webm: env.webm };
  } catch (error) {
    await context.close().catch((closeError) => log("WARN", `Cierre de contexto sin página: ${closeError.message}`));
    throw error;
  }
}

async function emptyState(page) {
  await page.locator(".video-partido-vacio").waitFor({ state: "visible" });
  assert.equal(await page.getByText("Aún no has seleccionado un vídeo.", { exact: true }).count(), 1);
}

async function navigateToParty(page, id) {
  await page.evaluate((partyId) => {
    history.pushState({}, "", `/app/partidos/${partyId}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, id);
}

async function executeCase(testCase, env) {
  const started = Date.now();
  let page;
  let context;
  try {
    if (testCase.browser) {
      ({ page, context, ...env.caseData } = await openCasePage(testCase, env));
      env.page = page;
    }
    await testCase.run(testCase.browser ? { ...env.caseData, page, state: env.caseData.state } : env);
    outcomes.push({ id: testCase.id, title: testCase.title, status: "aprobado", exitCode: 0, milliseconds: Date.now() - started, detail: "Criterios cumplidos." });
    log("PASS", `${testCase.id} — ${testCase.title}`);
  } catch (error) {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    outcomes.push({ id: testCase.id, title: testCase.title, status: "fallido", exitCode: 1, milliseconds: Date.now() - started, detail });
    log("ERROR", `${testCase.id} — ${detail}`);
    if (page && !page.isClosed()) {
      await mkdir(failureCaptures, { recursive: true });
      const capture = join(failureCaptures, `${testCase.id}-${runId}.png`);
      await page.screenshot({ path: capture, fullPage: true }).catch((captureError) => log("WARN", `No se guardó captura de fallo: ${captureError.message}`));
    }
  } finally {
    env.page = null;
    await context?.close().catch((error) => log("WARN", `Cierre de contexto: ${error.message}`));
  }
}

async function writeReport(command, selectedIds, setupDetail = "", retainDiagnosticIds = false) {
  await mkdir(evidence, { recursive: true });
  const failed = outcomes.filter(({ status }) => status === "fallido").map(({ id }) => id);
  const diagnostic = retainDiagnosticIds
    ? outcomes.filter(({ status }) => status === "diagnóstico").map(({ id }) => id)
    : [];
  const idsToRetry = [...new Set([...failed, ...diagnostic])];
  await writeFile(failuresPath, idsToRetry.length ? `${idsToRetry.join("\n")}\n` : "", "utf8");
  const lines = [
    "# Ejecución formal HU-26",
    "",
    `- Fecha: ${new Date().toISOString()}`,
    `- Base: 96de50cadc0c59e165663d41eaef7f3b8c9ca45b`,
    `- Código funcional aprobado: 95B11D67913378A5815EA0DAADD7C2B7FAA40DA54BC409E19FBE21D29C9DFC7F`,
    `- Node: ${process.version}`,
    `- Navegador: Chromium (Playwright API local)`,
    `- Comando: ${command}`,
    `- Casos seleccionados: ${selectedIds.join(", ") || "ninguno"}`,
    "- API simulada: `GET /api/v1/auth/sesion`, `GET /api/v1/partidos/:id` y `POST /api/v1/auth/logout`.",
    "- Alcance: pruebas de frontend con API interceptada; no prueban backend, MongoDB, carga ni persistencia en servidor.",
    `- Código de salida del lanzador: ${exitCode}.`,
    `- Log completo: ${logPath}.`,
    setupDetail ? `- Setup: ${setupDetail}` : "",
    "",
    "| ID | Estado | Código | Duración | Observación |",
    "|---|---|---:|---:|---|",
    ...outcomes.map(({ id, status, exitCode: code, milliseconds, detail }) => `| ${id} | ${status} | ${code} | ${milliseconds} ms | ${detail.replace(/\r?\n/g, " ").replaceAll("|", "\\|").slice(0, 600)} |`),
    "",
  ].filter((line) => line !== undefined);
  await writeFile(reportPath, `${lines.join("\n")}\n`, "utf8");
  await writeFile(logPath, `${logLines.join("\n")}\n`, "utf8");
}

function printUsage() {
  console.log("node .\\tests\\hu26-runner.mjs [--list | --only=ID[,ID] | --retry-failed]");
}

async function main() {
  let mp4;
  let webm;
  try {
    mp4 = await readFile(join(fixtureDirectory, "hu26-sintetico.mp4"));
    webm = await readFile(join(fixtureDirectory, "hu26-sintetico.webm"));
  } catch (error) {
    console.error(`No se pudieron leer las fixtures sintéticas: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  let previousFailures = [];
  if (process.argv.includes("--retry-failed")) {
    previousFailures = (await readFile(failuresPath, "utf8").catch(() => "")).split(/\r?\n/).filter(Boolean);
  }
  let parsed;
  try {
    parsed = parseArguments(process.argv.slice(2), previousFailures);
  } catch (error) {
    console.error(error.message);
    printUsage();
    process.exitCode = 2;
    return;
  }
  if (parsed.mode === "help") {
    printUsage();
    return;
  }
  if (parsed.mode === "list") {
    for (const testCase of CASES) console.log(`${testCase.id}\t${testCase.browser ? "Chromium" : "unitaria"}\t${testCase.title}`);
    return;
  }
  if (parsed.mode === "retry-failed" && parsed.ids.length === 0) {
    console.log("No hay casos fallidos registrados para repetir.");
    return;
  }

  await mkdir(evidence, { recursive: true });
  const selectedCases = CASES.filter(({ id }) => parsed.ids.includes(id));
  const env = { mp4, webm, caseData: {}, page: null };
  const browserCases = selectedCases.filter(({ browser: needsBrowser }) => needsBrowser);
  for (const testCase of selectedCases.filter(({ browser: needsBrowser }) => !needsBrowser)) {
    await executeCase(testCase, env);
  }

  let setupDetail = "";
  if (browserCases.length) {
    try {
      await startVite();
      browser = await chromium.launch({ headless: true });
      log("INFO", `Chromium iniciado; Vite local en ${appUrl}.`);
    } catch (error) {
      setupDetail = error instanceof Error ? error.stack ?? error.message : String(error);
      log("ERROR", `SETUP — no se ejecutaron casos Chromium: ${setupDetail}`);
      for (const testCase of browserCases) {
        outcomes.push({ id: testCase.id, title: testCase.title, status: "diagnóstico", exitCode: 2, milliseconds: 0, detail: "No ejecutado: fallo al preparar Vite/Chromium." });
      }
      exitCode = 2;
    }
  }

  if (browser && browser.isConnected()) {
    for (const testCase of browserCases) {
      if (!browser.isConnected()) {
        setupDetail = "Chromium se desconectó durante la batería.";
        outcomes.push({ id: testCase.id, title: testCase.title, status: "diagnóstico", exitCode: 2, milliseconds: 0, detail: "No ejecutado: Chromium se desconectó." });
        exitCode = 2;
        continue;
      }
      await executeCase(testCase, env);
    }
  }

  if (outcomes.some(({ status }) => status === "fallido")) exitCode = 1;
  try {
    await writeReport(
      `node .\\tests\\hu26-runner.mjs ${process.argv.slice(2).join(" ")}`.trim(),
      parsed.ids,
      setupDetail,
      parsed.mode === "retry-failed",
    );
  } catch (error) {
    log("ERROR", `No se pudo escribir el informe: ${error.message}`);
    exitCode = 2;
  } finally {
    await browser?.close().catch((error) => log("WARN", `Cierre de Chromium: ${error.message}`));
    await server?.close().catch((error) => log("WARN", `Cierre de Vite: ${error.message}`));
  }
  process.exitCode = exitCode;
}

await main();
