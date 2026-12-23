import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { entornoJwtDePrueba } from "./jwt-fixture.mjs";

const host = "127.0.0.1";
const puertoMongo = 27017;
const origen = `http://${host}:5173`;
const nombreCookie = "bmvision_sesion";
const nombreBase = "bmvision_hu05_test_" + randomBytes(12).toString("hex");
const contrasena = " Frase sintética de integración1 ";
const rutaAuth = "/api/v1/auth/";

async function escuchar(servidor) {
  servidor.listen(0, host);
  await once(servidor, "listening");
  return servidor.address().port;
}

async function cerrar(servidor) {
  if (!servidor?.listening) return;
  await new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
  });
}

function crearProxyMongo() {
  let disponible = true;
  const conexiones = new Set();
  const servidor = createServer((entrada) => {
    if (!disponible) {
      entrada.destroy();
      return;
    }

    const salida = createConnection({ host, port: puertoMongo });
    function cerrarPar() {
      entrada.destroy();
      salida.destroy();
    }
    for (const socket of [entrada, salida]) {
      conexiones.add(socket);
      socket.on("error", cerrarPar);
      socket.on("close", () => {
        conexiones.delete(socket);
        cerrarPar();
      });
    }
    entrada.pipe(salida);
    salida.pipe(entrada);
  });

  function interrumpir() {
    disponible = false;
    for (const socket of conexiones) socket.destroy();
  }

  return {
    escuchar: () => escuchar(servidor),
    interrumpir,
    restablecer() { disponible = true; },
    async cerrar() {
      interrumpir();
      await cerrar(servidor);
    },
  };
}

async function reservarPuerto() {
  const reserva = createServer();
  try {
    return await escuchar(reserva);
  } finally {
    await cerrar(reserva);
  }
}

function iniciarBackend(puerto, puertoProxy) {
  const env = {
    ...process.env,
    ...entornoJwtDePrueba,
    NODE_ENV: "test",
    HOST: host,
    PORT: String(puerto),
    MONGODB_DB: nombreBase,
    MONGODB_URI: `mongodb://${host}:${puertoProxy}/?serverSelectionTimeoutMS=2000&heartbeatFrequencyMS=500`,
    AUTH_ORIGEN: origen,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_DURACION_SEGUNDOS: "120",
  };
  const proceso = spawn(process.execPath, [fileURLToPath(new URL("../src/server.js", import.meta.url))], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const terminado = once(proceso, "close");
  let salida = "";
  const listo = new Promise((resolver) => {
    proceso.stdout.setEncoding("utf8").on("data", (datos) => {
      salida += datos;
      if (salida.includes("API de BMVISION iniciada.")) resolver(true);
    });
  });
  proceso.stderr.setEncoding("utf8").on("data", (datos) => { salida += datos; });
  return {
    listo: Promise.race([listo, terminado.then(() => false)]),
    leerSalida: () => salida,
    async cerrar() {
      if (proceso.exitCode === null && proceso.signalCode === null) proceso.kill();
      await terminado;
    },
  };
}

function calcularHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function leerSesion(respuesta) {
  assert.equal(respuesta.codigo, 200);
  assert.equal(respuesta.cookies.length, 1);
  const [cookie] = respuesta.cookies[0].split("; ");
  assert.ok(cookie.startsWith(nombreCookie + "="), "El inicio de sesión establece su cookie");
  const token = cookie.slice(nombreCookie.length + 1);
  assert.ok(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token), "El valor es un JWT de sesión válido");
  return { cookie, token, hash: calcularHash(token) };
}

function afirmarSinDatosSensibles(texto, marcadores) {
  for (const marcador of marcadores) {
    assert.ok(!texto.includes(marcador), "La salida contiene un dato sensible del fixture");
  }
}

function afirmarCierre(respuesta) {
  assert.equal(respuesta.codigo, 204);
  assert.equal(respuesta.cuerpo, "");
  assert.equal(respuesta.noStore, "no-store");
  assert.equal(respuesta.cookies.length, 1);
  assert.ok(respuesta.cookies[0].startsWith(nombreCookie + "=;"), "Se expira la cookie de autenticación");
}

function afirmarError(respuesta, codigo) {
  assert.equal(respuesta.codigo, codigo);
  assert.equal(respuesta.noStore, "no-store");
  assert.equal(respuesta.cookies.length, 0);
  const datos = JSON.parse(respuesta.cuerpo);
  assert.deepEqual(Object.keys(datos), ["mensaje"]);
  assert.ok(typeof datos.mensaje === "string" && datos.mensaje.length > 0);
}

describe("HU-05 con Express y MongoDB reales en loopback", () => {
  const inspector = new MongoClient(`mongodb://${host}:${puertoMongo}/?serverSelectionTimeoutMS=2000`);
  const base = inspector.db(nombreBase);
  const usuarios = base.collection("usuarios");
  const sesiones = base.collection("sesiones");
  const proxy = crearProxyMongo();
  const datosSensibles = [contrasena];
  let basePropia = false;
  let backend;
  let url;

  before(async () => {
    await base.command({ ping: 1 });
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;
    const puertoProxy = await proxy.escuchar();
    const puertoApi = await reservarPuerto();
    backend = iniciarBackend(puertoApi, puertoProxy);
    assert.equal(await backend.listo, true, "La API de prueba debe iniciar mediante el proxy local");
    url = `http://${host}:${puertoApi}${rutaAuth}`;
  }, { timeout: 8000 });

  after(async () => {
    try {
      await backend?.cerrar();
    } finally {
      try {
        await proxy.cerrar();
      } finally {
        try {
          if (basePropia) await base.dropDatabase();
        } finally {
          await inspector.close();
        }
      }
    }
    if (backend) afirmarSinDatosSensibles(backend.leerSalida(), datosSensibles);
  });

  async function solicitar(ruta, { metodo = "GET", cookie, datos, cabeceras = {} } = {}) {
    const headers = { ...cabeceras };
    if (cookie) headers.Cookie = cookie;
    if (datos !== undefined) headers["Content-Type"] = "application/json";
    const respuesta = await fetch(url + ruta, {
      method: metodo,
      headers,
      body: datos === undefined ? undefined : JSON.stringify(datos),
      signal: AbortSignal.timeout(6000),
    });
    return {
      codigo: respuesta.status,
      noStore: respuesta.headers.get("cache-control"),
      cookies: respuesta.headers.getSetCookie(),
      cuerpo: await respuesta.text(),
    };
  }

  async function registrar(correo) {
    const respuesta = await solicitar("registro", {
      metodo: "POST",
      datos: { nombre: "Cuenta sintética HU-05", correo, contrasena },
    });
    assert.equal(respuesta.codigo, 201);
    const usuario = await usuarios.findOne({ correo });
    assert.ok(usuario?._id);
    assert.ok(typeof usuario.hashContrasena === "string");
    datosSensibles.push(usuario.hashContrasena);
    return usuario;
  }

  async function autenticar(correo) {
    const respuesta = await solicitar("login", {
      metodo: "POST",
      cabeceras: { Origin: origen },
      datos: { correo, contrasena },
    });
    const sesion = leerSesion(respuesta);
    datosSensibles.push(sesion.cookie, sesion.token, sesion.hash);
    afirmarSinDatosSensibles(respuesta.cuerpo, datosSensibles);
    return sesion;
  }

  function cerrarSesion(cookie, { ruta = "logout", datos, cabeceras = { Origin: origen } } = {}) {
    return solicitar(ruta, { metodo: "POST", cookie, datos, cabeceras });
  }

  function consultar(cookie) {
    return solicitar("sesion", { cookie });
  }

  function buscar(sesion) {
    return sesiones.findOne({ hashToken: sesion.hash });
  }

  test("CS-I01 revoca exclusivamente la sesión actual, preserva la cuenta y permite autenticarse de nuevo", async () => {
    const correo = "cierre-i01@example.test";
    const cuenta = await registrar(correo);
    const primera = await autenticar(correo);
    const segunda = await autenticar(correo);
    assert.ok(primera.hash !== segunda.hash, "Dos inicios de sesión crean credenciales distintas");
    const [primeraDocumento, segundaDocumento] = await Promise.all([buscar(primera), buscar(segunda)]);
    assert.ok(primeraDocumento?.idUsuario.equals(cuenta._id));
    assert.ok(segundaDocumento?.idUsuario.equals(cuenta._id));
    assert.equal((await consultar(primera.cookie)).codigo, 200);
    assert.equal((await consultar(segunda.cookie)).codigo, 200);

    afirmarCierre(await cerrarSesion(primera.cookie));
    assert.ok(await buscar(primera) === null, "MongoDB ya no contiene la sesión cerrada");
    afirmarError(await consultar(primera.cookie), 401);
    afirmarError(await consultar(), 401);
    afirmarCierre(await cerrarSesion(primera.cookie));

    const conservada = await buscar(segunda);
    assert.ok(conservada?._id.equals(segundaDocumento._id), "La segunda sesión conserva el mismo documento");
    assert.equal((await consultar(segunda.cookie)).codigo, 200);
    const cuentaConservada = await usuarios.findOne({ _id: cuenta._id });
    assert.ok(cuentaConservada?.hashContrasena === cuenta.hashContrasena, "La cuenta conserva su contraseña");
    const nueva = await autenticar(correo);
    assert.ok(nueva.hash !== primera.hash);
    assert.equal((await consultar(nueva.cookie)).codigo, 200);
    afirmarError(await consultar(primera.cookie), 401);
  });

  test("CS-I02 cierra sesiones ausentes, desconocidas o caducadas de manera idempotente", async () => {
    const correo = "cierre-i02@example.test";
    await registrar(correo);
    const caducada = await autenticar(correo);
    const expiracion = await sesiones.updateOne({ hashToken: caducada.hash }, {
      $set: { fechaExpiracion: new Date(0) },
    });
    assert.equal(expiracion.matchedCount, 1);
    afirmarError(await consultar(caducada.cookie), 401);
    afirmarCierre(await cerrarSesion(caducada.cookie));
    assert.ok(await buscar(caducada) === null, "La sesión caducada no permanece en MongoDB");
    afirmarCierre(await cerrarSesion(caducada.cookie));

    const tokenInexistente = randomBytes(32).toString("base64url");
    datosSensibles.push(tokenInexistente, calcularHash(tokenInexistente));
    afirmarCierre(await cerrarSesion(`${nombreCookie}=${tokenInexistente}`));
    afirmarCierre(await cerrarSesion());
  });

  test("CS-I03 ignora los identificadores de sesión y cuenta suministrados en URL o JSON", async () => {
    const correo = "cierre-i03@example.test";
    const correoAjeno = "cierre-i03-otra@example.test";
    await registrar(correo);
    const cuentaAjena = await registrar(correoAjeno);
    const actual = await autenticar(correo);
    const ajena = await autenticar(correoAjeno);
    const sesionAjena = await buscar(ajena);
    assert.ok(sesionAjena?._id);
    const datos = { idUsuario: cuentaAjena._id.toHexString(), idSesion: sesionAjena._id.toHexString() };
    const consulta = new URLSearchParams(datos);

    afirmarCierre(await cerrarSesion(undefined, { ruta: "logout?" + consulta, datos: { ...datos, hashToken: ajena.hash } }));
    assert.equal((await consultar(ajena.cookie)).codigo, 200);
    afirmarCierre(await cerrarSesion(actual.cookie, { ruta: "logout?" + consulta, datos: { ...datos, hashToken: ajena.hash } }));
    afirmarError(await consultar(actual.cookie), 401);
    assert.equal((await consultar(ajena.cookie)).codigo, 200);
    assert.ok((await buscar(ajena))?._id.equals(sesionAjena._id));
    assert.ok(await usuarios.findOne({ _id: cuentaAjena._id }));
  });

  test("CS-I04 GET y origen no autorizado no borran la sesión ni la cookie", async () => {
    const correo = "cierre-i04@example.test";
    await registrar(correo);
    const sesion = await autenticar(correo);
    const respuestaGet = await solicitar("logout", { cookie: sesion.cookie, cabeceras: { Origin: origen } });
    assert.equal(respuestaGet.codigo, 404);
    assert.equal(respuestaGet.cookies.length, 0);
    for (const cabeceras of [{}, { Origin: "null" }, { Origin: "http://localhost:5173" }, { Origin: "inválido" }]) {
      const rechazo = await cerrarSesion(sesion.cookie, { cabeceras });
      afirmarError(rechazo, 400);
      afirmarSinDatosSensibles(rechazo.cuerpo, datosSensibles);
      assert.equal((await consultar(sesion.cookie)).codigo, 200);
    }
    assert.ok(await buscar(sesion));
  });

  test("CS-I05 un corte de MongoDB responde 500 sin expirar la cookie y la misma conexión recuperada permite reintentar", async () => {
    const correo = "cierre-i05@example.test";
    await registrar(correo);
    const sesion = await autenticar(correo);
    const otroDispositivo = await autenticar(correo);
    assert.ok(await buscar(sesion));

    proxy.interrumpir();
    try {
      const rechazo = await cerrarSesion(sesion.cookie);
      afirmarError(rechazo, 500);
      afirmarSinDatosSensibles(rechazo.cuerpo, datosSensibles);
      assert.ok(await buscar(sesion), "El observador directo comprueba que la sesión no se borró");
    } finally {
      proxy.restablecer();
    }

    afirmarCierre(await cerrarSesion(sesion.cookie));
    assert.ok(await buscar(sesion) === null);
    afirmarError(await consultar(sesion.cookie), 401);
    assert.equal((await consultar(otroDispositivo.cookie)).codigo, 200);
    afirmarSinDatosSensibles(backend.leerSalida(), datosSensibles);
  });
});
