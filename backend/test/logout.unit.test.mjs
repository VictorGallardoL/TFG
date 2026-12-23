import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarSesiones } from "../src/persistencia/sesiones.js";

const host = "127.0.0.1";
const origenLocal = "http://127.0.0.1:5173";
const origenSeguro = "https://cuentas.example.test";
const token = await firmarJwtDePrueba();
const otroToken = await firmarJwtDePrueba();
const hashToken = hashJwtDePrueba(token);

async function abrirApp(t, { segura = false, eliminar } = {}) {
  const origen = segura ? origenSeguro : origenLocal;
  const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
    AUTH_ORIGEN: origen,
    NODE_ENV: segura ? "production" : "test",
    AUTH_PERMITIR_HTTP_LOCAL: "true",
  }, host);
  const borrados = [];
  const app = crearApp({
    autenticacion: {
      configuracion,
      sesiones: {
        async eliminarSesionPorHashToken(hash) {
          borrados.push(hash);
          await eliminar?.();
        },
      },
    },
  });
  const servidor = createServer(app);
  servidor.listen(0, host);
  await once(servidor, "listening");
  t.after(() => new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
  }));
  const url = `http://${host}:${servidor.address().port}/api/v1/auth/logout`;
  const nombre = configuracion.nombreCookie;
  return {
    borrados,
    nombre,
    cookie: `${nombre}=${token}`,
    solicitar(cabeceras = { Origin: origen }, { metodo = "POST", consulta = "", cuerpo } = {}) {
      return fetch(url + consulta, {
        method: metodo,
        headers: cuerpo === undefined ? cabeceras : { "Content-Type": "application/json", ...cabeceras },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(5000),
      });
    },
  };
}

async function afirmarCierre(respuesta, nombre, segura = false) {
  assert.equal(respuesta.status, 204);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  assert.equal(await respuesta.text(), "");
  const cookies = respuesta.headers.getSetCookie();
  assert.equal(cookies.length, 1);
  const [par, ...atributos] = cookies[0].split("; ");
  assert.ok(par === `${nombre}=`, "La cookie de sesión se vacía usando su nombre original");
  for (const atributo of ["Path=/", "HttpOnly", "SameSite=Lax"]) {
    assert.ok(atributos.includes(atributo), `Se conserva ${atributo}`);
  }
  assert.equal(atributos.includes("Secure"), segura);
  assert.ok(!atributos.some((atributo) => atributo.startsWith("Domain=")));
  const expires = atributos.find((atributo) => atributo.startsWith("Expires="));
  assert.ok(expires && Date.parse(expires.slice("Expires=".length)) < Date.now(), "La cookie queda caducada");
}

async function afirmarRechazo(respuesta, codigo, marcadores = []) {
  assert.equal(respuesta.status, codigo);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  assert.equal(respuesta.headers.getSetCookie().length, 0);
  const datos = await respuesta.json();
  assert.deepEqual(Object.keys(datos), ["mensaje"]);
  assert.ok(typeof datos.mensaje === "string" && datos.mensaje.length > 0);
  for (const marcador of marcadores) {
    assert.ok(!datos.mensaje.includes(marcador), "La respuesta no divulga valores internos ni sensibles");
  }
}

test("CS-U01 selecciona el hash SHA-256 de la cookie aunque reciba otros identificadores", async (t) => {
  const app = await abrirApp(t);
  const respuesta = await app.solicitar({
    Origin: origenLocal,
    Cookie: `preferencia=${otroToken}; ${app.cookie}`,
  }, { consulta: "?idUsuario=otra-cuenta", cuerpo: { hashToken: otroToken } });
  await afirmarCierre(respuesta, app.nombre);
  assert.equal(app.borrados.length, 1);
  assert.ok(app.borrados[0] === hashToken, "El repositorio recibe el hash de la cookie actual");
});

test("CS-U02 la cookie ausente, ajena, vacía, inválida o duplicada no selecciona una sesión", async (t) => {
  const app = await abrirApp(t);
  for (const cookie of [
    undefined, `distinta=${token}`, `${app.nombre}=`, `${app.nombre}=incorrecto`,
    `${app.nombre}=${"=".repeat(43)}`, `${app.cookie}; ${app.nombre}=${otroToken}`,
  ]) {
    const cabeceras = { Origin: origenLocal };
    if (cookie !== undefined) cabeceras.Cookie = cookie;
    await afirmarCierre(await app.solicitar(cabeceras), app.nombre);
  }
  assert.equal(app.borrados.length, 0);
});

test("CS-U03 rechaza orígenes ausentes, nulos, distintos e inválidos y contextos no permitidos", async (t) => {
  const app = await abrirApp(t);
  for (const cabeceras of [
    {}, { Origin: "null" }, { Origin: "http://localhost:5173" }, { Origin: origenLocal + "/" },
    { Origin: "sin-origen" }, { Origin: origenLocal + ", " + origenLocal },
    { Origin: origenLocal, "Sec-Fetch-Site": "same-site" },
    { Origin: origenLocal, "Sec-Fetch-Site": "cross-site" },
  ]) {
    const respuesta = await app.solicitar({ Cookie: app.cookie, ...cabeceras });
    await afirmarRechazo(respuesta, 400, [token]);
    assert.equal(respuesta.headers.get("access-control-allow-origin"), null);
    assert.equal(app.borrados.length, 0);
  }
});

test("CS-U04 la configuración de producción rechaza HTTP y conserva los atributos de cookie con proxy seguro", async (t) => {
  const app = await abrirApp(t, { segura: true });
  const cabeceras = { Origin: origenSeguro, Cookie: app.cookie };
  await afirmarRechazo(await app.solicitar(cabeceras), 400, [token]);
  assert.equal(app.borrados.length, 0);
  const respuesta = await app.solicitar({ ...cabeceras, "X-Forwarded-Proto": "https" });
  await afirmarCierre(respuesta, "__Host-bmvision_sesion", true);
  assert.equal(app.borrados.length, 1);
  assert.ok(app.borrados[0] === hashToken, "El token se invalida bajo el transporte autorizado");
});

test("CS-U05 GET no ejecuta el cierre aunque incluya origen y cookie válidos", async (t) => {
  const app = await abrirApp(t);
  const respuesta = await app.solicitar({ Origin: origenLocal, Cookie: app.cookie }, { metodo: "GET" });
  assert.equal(respuesta.status, 404);
  assert.equal(respuesta.headers.getSetCookie().length, 0);
  await respuesta.text();
  assert.equal(app.borrados.length, 0);
});

test("CS-U06 el error interno no expira la cookie y un reintento puede completar el cierre", async (t) => {
  const marcador = "detalle interno reservado";
  let disponible = false;
  const app = await abrirApp(t, {
    eliminar() {
      if (!disponible) throw new Error(`${marcador}: ${token}`);
    },
  });
  const cabeceras = { Origin: origenLocal, Cookie: app.cookie };
  await afirmarRechazo(await app.solicitar(cabeceras), 500, [marcador, token, hashToken]);
  disponible = true;
  await afirmarCierre(await app.solicitar(cabeceras), app.nombre);
  assert.equal(app.borrados.length, 2);
  assert.ok(app.borrados.every((hash) => hash === hashToken), "Ambos intentos se limitan a la sesión actual");
});

test("CS-U07 el repositorio pide un borrado individual por hash y exige confirmación", async () => {
  const confirmacion = { acknowledged: true, deletedCount: 0 };
  const filtros = [];
  const repositorio = await conectarSesiones({
    collection(nombre) {
      assert.equal(nombre, "sesiones");
      return {
        async createIndexes() {},
        async deleteOne(filtro, opciones) {
          filtros.push(filtro);
          assert.ok(opciones.writeConcern.w >= 1, "El borrado requiere confirmación del servidor");
          return confirmacion;
        },
      };
    },
  });
  assert.equal(await repositorio.eliminarSesionPorHashToken(hashToken), confirmacion);
  assert.equal(filtros.length, 1);
  assert.deepEqual(Object.keys(filtros[0]), ["hashToken"]);
  assert.ok(filtros[0].hashToken === hashToken, "No se incluyen identificadores de usuario ni otros selectores");
});
