import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";

let app;
const perfil = { nombre: "Cuenta ficticia HU07", correo: "hu07-focus@example.test" };
function deferred() {
  let resolve;
  const promise = new Promise((resolver) => { resolve = resolver; });
  return { promise, resolve };
}
test.beforeAll(async () => { app = await iniciarFrontendAislado(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => {
  await aislarNavegacion(page, app.url);
  await page.route("**/api/v1/auth/sesion", (route) => route.fulfill({ json: { usuario: { id: "hu07-focus", rol: "USER" } } }));
  await page.route("**/api/v1/perfil", (route) => route.fulfill({ json: perfil }));
});

test("HU07-E10 foco natural útil después del CSRF y conservación del foco del usuario", async ({ page }) => {
  const llegada = deferred();
  const liberar = deferred();
  await page.route("**/api/v1/auth/csrf", async (route) => {
    llegada.resolve();
    await liberar.promise;
    await route.fulfill({ json: { token: "token-ficticio-solo-en-memoria" } });
  });
  try {
    await page.goto(app.url + "/app/perfil");
    await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Editar datos", exact: true }).click();
    await llegada.promise;
    const nombre = page.getByLabel("Nombre", { exact: true });
    await expect(nombre).toBeDisabled();
    const csrfFinal = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/csrf");
    liberar.resolve();
    expect((await csrfFinal).status()).toBe(200);
    await expect(nombre).toBeEnabled();
    // No focus() or synthetic focus: this asserts the natural focus promised by E10.
    await expect(nombre).toBeFocused();
    await expect(nombre).toBeVisible();
    // A distinct second edit cycle verifies that completion does not steal focus
    // after the user deliberately moves to an always enabled navigation control.
    await page.getByRole("button", { name: "Cancelar", exact: true }).click();
    await page.unroute("**/api/v1/auth/csrf");
    const llegadaB = deferred();
    const liberarB = deferred();
    await page.route("**/api/v1/auth/csrf", async (route) => {
      llegadaB.resolve();
      await liberarB.promise;
      await route.fulfill({ json: { token: "otro-token-ficticio-en-memoria" } });
    });
    await page.getByRole("button", { name: "Editar datos", exact: true }).click();
    await llegadaB.promise;
    const destinoUsuario = page.getByRole("button", { name: "Cerrar sesión", exact: true });
    for (let paso = 0; paso < 20 && !(await destinoUsuario.evaluate((elemento) => elemento === document.activeElement)); paso += 1) {
      await page.keyboard.press("Tab");
    }
    await expect(destinoUsuario).toBeVisible();
    await expect(destinoUsuario).toBeFocused();
    liberarB.resolve();
    await expect(nombre).toBeEnabled();
    await expect(destinoUsuario).toBeFocused();
  } finally {
    liberar.resolve();
  }
});

// State-driven HTTP fixture: StrictMode duplicate GETs observe the same phase.
async function escenario(page) {
  const s = { perfil: { ...perfil }, puts: [], getError: false, token: 'csrf-ficticio-A', onPut: null };
  await page.route('**/api/v1/auth/csrf', route => route.fulfill({ json: { token: s.token } }));
  await page.route('**/api/v1/perfil', async route => {
    if (route.request().method() === 'GET') return route.fulfill(s.getError ? { status: 500, json: { codigo: 'ERROR_INTERNO' } } : { json: s.perfil });
    const body = route.request().postDataJSON();
    s.puts.push(body);
    if (s.onPut) return s.onPut(route, body);
    s.perfil = { nombre: body.nombre, correo: body.correo };
    return route.fulfill({ json: s.perfil });
  });
  await page.goto(app.url + '/app/perfil');
  await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  return s;
}
const nombre = p => p.getByLabel('Nombre', { exact: true });
const correo = p => p.getByLabel('Correo electrónico', { exact: true });
const password = p => p.getByLabel('Contraseña actual', { exact: true });
const guardar = p => p.getByRole('button', { name: 'Guardar cambios', exact: true });
const exito = p => p.getByText('Los cambios de tu perfil se han guardado correctamente', { exact: true });
async function editar(p) { await p.getByRole('button', { name: 'Editar datos', exact: true }).click(); await expect(nombre(p)).toBeEnabled(); }
async function cambiarCorreo(p) { await correo(p).fill('nuevo-hu07@example.test'); await password(p).fill('ClaveFicticia1!'); }
async function bloqueo(p, s) {
  const total = s.puts.length;
  await expect(guardar(p)).toHaveCount(0);
  if (await p.locator('form.perfil-formulario').count()) await p.locator('form.perfil-formulario').evaluate(f => f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await p.keyboard.press('Enter');
  expect(s.puts.length).toBe(total);
}
async function consultar(p) { await p.getByRole('button', { name: /Consultar el perfil de nuevo|Consultar los datos actuales/, exact: true }).click(); }

test('HU07-E01 consulta y edición dentro de tarjeta', async ({ page }) => {
  await escenario(page); await expect(page.locator('.perfil-datos input')).toHaveCount(0);
  await editar(page); await expect(nombre(page)).toHaveValue(perfil.nombre); await expect(correo(page)).toHaveValue(perfil.correo);
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page).toHaveURL(app.url+'/app/perfil');
});
test('HU07-E02 cancelar restaura originales sin PUT', async ({ page }) => {
  const s=await escenario(page); await editar(page); await nombre(page).fill('Borrador'); await cambiarCorreo(page);
  await page.getByRole('button',{name:'Cancelar',exact:true}).click(); await expect(page.getByText(perfil.correo,{exact:true})).toBeVisible(); expect(s.puts).toHaveLength(0);
  await editar(page); await expect(nombre(page)).toHaveValue(perfil.nombre); await cambiarCorreo(page); await expect(password(page)).toHaveValue('ClaveFicticia1!');
  await page.getByRole('button',{name:'Cancelar',exact:true}).click(); await editar(page); await correo(page).fill('otro@example.test'); await expect(password(page)).toHaveValue('');
});
test('HU07-E03 nombre con Enter sin contraseña',async({page})=>{
  const s=await escenario(page); await editar(page); await nombre(page).fill('  Nombre actualizado  '); await nombre(page).press('Enter'); await expect(exito(page)).toBeVisible();
  expect(s.puts).toEqual([{nombre:'Nombre actualizado',correo:perfil.correo}]); await expect(page.getByText('Nombre actualizado',{exact:true})).toBeVisible(); await editar(page); await expect(exito(page)).toHaveCount(0);
});
test('HU07-E04 contraseña condicional y borrado al restaurar correo',async({page})=>{
  await escenario(page); await editar(page); await expect(password(page)).toHaveCount(0); await cambiarCorreo(page);
  await password(page).fill(' contraseña literal '); await expect(password(page)).toHaveValue(' contraseña literal ');
  await correo(page).fill(' '+perfil.correo.toUpperCase()+' '); await expect(password(page)).toHaveCount(0);
  await correo(page).fill('nuevo@example.test'); await expect(password(page)).toHaveValue('');
});
test('HU07-E05 ambos campos cuerpo completo y confirmación',async({page})=>{
  const s=await escenario(page); await editar(page); await nombre(page).fill('Nuevo nombre'); await cambiarCorreo(page); await guardar(page).click(); await expect(exito(page)).toBeVisible();
  expect(s.puts).toEqual([{nombre:'Nuevo nombre',correo:'nuevo-hu07@example.test',contrasenaActual:'ClaveFicticia1!'}]); await expect(page.getByText('nuevo-hu07@example.test',{exact:true})).toBeVisible();
});
test('HU07-E06 validación accesible y foco primer error',async({page})=>{
  const s=await escenario(page); await editar(page); await expect(page.locator('.perfil-error-campo')).toHaveCount(0);
  for(const valor of ['', '   ', 'ñ'.repeat(101)]) {await nombre(page).fill(valor); await nombre(page).press('Tab'); await expect(nombre(page)).toHaveAttribute('aria-invalid','true'); await expect(nombre(page)).toHaveAttribute('aria-describedby','perfil-nombre-error'); await expect(guardar(page)).toBeDisabled();}
  await page.locator('form.perfil-formulario').evaluate(f=>f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))); await expect(nombre(page)).toBeFocused();
  await nombre(page).fill('Correcto'); await expect(nombre(page)).toHaveAttribute('aria-invalid','false');
  for(const valor of ['incorrecto','a'.repeat(244)+'@example.test']){await correo(page).fill(valor);await correo(page).press('Tab');await expect(correo(page)).toHaveAttribute('aria-invalid','true');await expect(guardar(page)).toBeDisabled();}
  await correo(page).fill(perfil.correo); await expect(page.locator('.perfil-error-campo')).toHaveCount(0); expect(s.puts).toHaveLength(0);
});
test('HU07-E07 current-password toggle y pegado',async({page})=>{
  await escenario(page); await editar(page); await correo(page).fill('nuevo@example.test'); await expect(password(page)).toHaveAttribute('autocomplete','current-password');
  await password(page).evaluate(el=>{const e=new Event('paste',{bubbles:true,cancelable:true}); if(!el.dispatchEvent(e)) throw new Error('paste bloqueado');});
  await password(page).fill(' espacio literal '); await page.getByRole('button',{name:'Mostrar contraseña actual',exact:true}).click(); await expect(password(page)).toHaveAttribute('type','text');await expect(password(page)).toHaveValue(' espacio literal ');
  await page.getByRole('button',{name:'Ocultar contraseña actual',exact:true}).click();await expect(password(page)).toHaveAttribute('type','password');
});
test('HU07-E08 seis errores asignados a campos visibles o general',async({page})=>{
  const s=await escenario(page);
  for(const [codigo,status,campo] of [['CORREO_DUPLICADO',409,'correo'],['CONTRASENA_REQUERIDA',400,'password'],['REAUTENTICACION_RECHAZADA',403,'password'],['REAUTENTICACION_LIMITADA',429,'password'],['CAPACIDAD_REAUTENTICACION_AGOTADA',429,'general'],['ORIGEN_NO_PERMITIDO',403,'general']]){
    await editar(page);await cambiarCorreo(page);s.onPut=r=>r.fulfill({status,json:{codigo,mensaje:'Error seguro'}});await guardar(page).click();
    if(campo==='general') await expect(page.locator('.perfil-error-general')).toBeVisible(); else await expect(campo==='correo'?correo(page):password(page)).toHaveAttribute('aria-invalid','true');
    await expect(password(page)).toBeVisible();await page.getByRole('button',{name:'Cancelar',exact:true}).click();
  }
});
test('HU07-E09 envío único aun con submit programático mientras guarda',async({page})=>{
  const s=await escenario(page),gate=deferred(),llegada=deferred();s.onPut=async r=>{llegada.resolve();await gate.promise;await r.fulfill({json:{nombre:'Nuevo',correo:perfil.correo}});};
  try{await editar(page);await nombre(page).fill('Nuevo');await guardar(page).click();await llegada.promise;await expect(nombre(page)).toBeDisabled();await page.locator('form').evaluate(f=>{f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});await page.keyboard.press('Enter');expect(s.puts).toHaveLength(1);gate.resolve();await expect(exito(page)).toBeVisible();}finally{gate.resolve();}
});
test('HU07-E11 error específico enfoca correo y contraseña',async({page})=>{
  const s=await escenario(page);await editar(page);await cambiarCorreo(page);s.onPut=r=>r.fulfill({status:409,json:{codigo:'CORREO_DUPLICADO'}});await guardar(page).click();await expect(correo(page)).toBeFocused();
  await correo(page).fill('otro@example.test');await password(page).fill('incorrecta');s.onPut=r=>r.fulfill({status:403,json:{codigo:'REAUTENTICACION_RECHAZADA'}});await guardar(page).click();await expect(password(page)).toBeFocused();
});

async function ignorarAbortSoloPeticionRetenida(page, ruta, metodo) {
  await page.addInitScript(({ ruta, metodo }) => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === ruta && (init?.method ?? 'GET') === metodo) {
        const { signal: _omitida, ...resto } = init ?? {};
        return original(input, resto);
      }
      return original(input, init);
    };
  }, { ruta, metodo });
}
async function casoTimeoutCsrf(page,nativo){
  await ignorarAbortSoloPeticionRetenida(page,'/api/v1/auth/csrf','GET');
  if(!nativo) await page.clock.install();
  await escenario(page); const gate=deferred(),llegada=deferred(); let fase='retenida';
  await page.route('**/api/v1/auth/csrf',async r=>{if(fase==='retenida'){llegada.resolve();await gate.promise;}await r.fulfill({json:{token:'ficticio-timeout'}});});
  try {await page.getByRole('button',{name:'Editar datos',exact:true}).click();await llegada.promise;await expect(nombre(page)).toBeDisabled();
    if(!nativo) await page.clock.fastForward(15001);
    await expect(page.getByText('La solicitud de seguridad tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.',{exact:true})).toBeVisible({timeout:nativo?20000:5000});
    fase='nueva';await page.getByRole('button',{name:'Reintentar protección de seguridad',exact:true}).click();await expect(nombre(page)).toBeEnabled();await nombre(page).fill('Operación nueva');
    gate.resolve();await expect(nombre(page)).toHaveValue('Operación nueva');await expect(page.locator('.perfil-error-general')).toHaveCount(0);
  }finally{gate.resolve();}
}
async function casoTimeoutPut(page,nativo){
  await ignorarAbortSoloPeticionRetenida(page,'/api/v1/perfil','PUT');if(!nativo) await page.clock.install();
  const s=await escenario(page),gate=deferred(),llegada=deferred();s.onPut=async r=>{llegada.resolve();await gate.promise;await r.fulfill({json:{nombre:'Respuesta privada antigua',correo:perfil.correo}});};
  try{await editar(page);await nombre(page).fill('Cambio pendiente');await guardar(page).click();await llegada.promise;
    if(!nativo) await page.clock.fastForward(15001);
    await expect(page.getByText(/No se pudo confirmar el resultado\. El servidor/)).toBeVisible({timeout:nativo?20000:5000});await bloqueo(page,s);await consultar(page);
    await expect(page.getByText(perfil.nombre,{exact:true})).toBeVisible();await expect(page.getByText(/escritura anterior podría seguir procesándose/)).toBeVisible();
    await editar(page);await nombre(page).fill('Borrador independiente');gate.resolve();await expect(nombre(page)).toHaveValue('Borrador independiente');await expect(page.getByText('Respuesta privada antigua',{exact:true})).toHaveCount(0);expect(s.puts).toHaveLength(1);
  }finally{gate.resolve();}
}
test('HU07-E12 timeout CSRF virtual descarta respuesta antigua',async({page})=>casoTimeoutCsrf(page,false));
test('HU07-E13 timeout PUT virtual y reconciliación original con respuesta tardía',async({page})=>casoTimeoutPut(page,false));
test('HU07-E12-NATIVO timeout CSRF 15 segundos sin rechazo fetch',async({page})=>casoTimeoutCsrf(page,true));
test('HU07-E13-NATIVO timeout PUT 15 segundos sin rechazo fetch',async({page})=>casoTimeoutPut(page,true));
test('HU07-E14 HTTP 5xx conduce a GET sin repetir PUT',async({page})=>{
  const s=await escenario(page);s.onPut=r=>r.fulfill({status:500,json:{codigo:'ERROR_INTERNO',mensaje:'Seguro'}});await editar(page);await nombre(page).fill('Cambio');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toContainText('no pudo confirmar');await bloqueo(page,s);await consultar(page);await expect(page.getByText(perfil.nombre,{exact:true})).toBeVisible();await expect(page.getByText(/escritura anterior podría seguir procesándose/)).toBeVisible();expect(s.puts).toHaveLength(1);
});
test('HU07-E15 transporte incierto puede ocultar datos modificados',async({page})=>{
  const s=await escenario(page);s.onPut=async(r,b)=>{s.perfil={nombre:b.nombre,correo:b.correo};await r.abort('failed');};await editar(page);await nombre(page).fill('Cambio realizado simulado');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toContainText('No se pudo confirmar');await bloqueo(page,s);await consultar(page);await expect(page.getByText('Cambio realizado simulado',{exact:true})).toBeVisible();expect(s.puts).toHaveLength(1);
});
test('HU07-E16 reconciliación fallida bloquea y éxito adopta original o modificado',async({page})=>{
  for(const observado of [perfil,{nombre:'Estado modificado',correo:perfil.correo}]){
    const s=await escenario(page);s.onPut=r=>r.fulfill({status:503,json:{codigo:'ERROR_INTERNO'}});await editar(page);await nombre(page).fill('Cambio');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toBeVisible();s.getError=true;await consultar(page);await expect(page.getByRole('button',{name:'Reintentar',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Editar datos',exact:true})).toHaveCount(0);await page.keyboard.press('Enter');expect(s.puts).toHaveLength(1);s.perfil={...observado};s.getError=false;await page.getByRole('button',{name:'Reintentar',exact:true}).click();await expect(page.getByText(observado.nombre,{exact:true})).toBeVisible();await editar(page);await expect(nombre(page)).toHaveValue(observado.nombre);expect(s.puts).toHaveLength(1);
  }
});
test('HU07-E17 respuestas privadas viejas tras logout correcto fallido cambio cuenta y desmontaje',async({page})=>{
  await ignorarAbortSoloPeticionRetenida(page,'/api/v1/perfil','PUT');
  for(const fase of ['logout-ok','logout-error','cuenta','desmontaje']){
    const s=await escenario(page),llegada=deferred(),gate=deferred(),lectura=deferred(),recuperar=deferred();s.onPut=async r=>{llegada.resolve();await gate.promise;await r.fulfill({json:{nombre:'MARCADOR PRIVADO ANTIGUO',correo:perfil.correo}});};
    try{await editar(page);await nombre(page).fill('Cambio pendiente');await guardar(page).click();await llegada.promise;
      if(fase==='logout-error') await page.route('**/api/v1/perfil',async r=>{if(r.request().method()!=='GET')return r.fallback();lectura.resolve();await recuperar.promise;await r.fulfill({json:perfil});});
      if(fase.startsWith('logout')){
        await page.route('**/api/v1/auth/logout',r=>r.fulfill(fase==='logout-ok'?{status:204}:{status:500,json:{mensaje:'Cierre fallido'}}));
        await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
        if(fase==='logout-ok') await expect(page).toHaveURL(app.url+'/');else {await expect(page.getByText(/No se pudo cerrar tu sesión/)).toBeVisible();await lectura.promise;await expect(page.getByText(perfil.nombre,{exact:true})).toHaveCount(0);}
      }else if(fase==='cuenta'){
        await page.goto(app.url+'/login');await page.route('**/api/v1/auth/sesion',r=>r.fulfill({json:{usuario:{id:'otra-cuenta',rol:'USER'}}}));s.perfil={nombre:'Cuenta B',correo:'cuenta-b@example.test'};await page.goto(app.url+'/app/perfil');await expect(page.getByText('Cuenta B',{exact:true})).toBeVisible();
      }else {await page.getByRole('link',{name:'Panel principal',exact:true}).click();await expect(page).toHaveURL(app.url+'/app');}
      gate.resolve();await expect(page.getByText('MARCADOR PRIVADO ANTIGUO',{exact:true})).toHaveCount(0);
      if(fase==='logout-error'){recuperar.resolve();await expect(page.getByText(perfil.nombre,{exact:true})).toBeVisible();}
    }finally{gate.resolve();recuperar.resolve();}
  }
});
test('HU07-E18 teclado labels avisos foco y contraste WCAG AA',async({page})=>{
  await escenario(page);await editar(page);await nombre(page).fill('   ');await nombre(page).press('Tab');await expect(correo(page)).toBeFocused();expect(await correo(page).evaluate(el=>el.labels.length)).toBe(1);
  await expect(page.locator('#perfil-nombre-error')).toBeVisible();await expect(nombre(page)).toHaveAttribute('aria-describedby','perfil-nombre-error');await page.keyboard.press('Shift+Tab');await expect(nombre(page)).toBeFocused();expect(await nombre(page).evaluate(e=>e.matches(':focus-visible'))).toBe(true);
  await nombre(page).fill('Nombre accesible');await nombre(page).press('Enter');await expect(exito(page)).toHaveAttribute('role','status');
  const ratio=await exito(page).evaluate(el=>{const lum=color=>{const rgb=color.match(/[\d.]+/g).slice(0,3).map(Number).map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};const a=lum(getComputedStyle(el).color),b=lum(getComputedStyle(el).backgroundColor);return(Math.max(a,b)+.05)/(Math.min(a,b)+.05);});expect(ratio).toBeGreaterThanOrEqual(4.5);
});
for(const ancho of [360,768,1280])test(`HU07-E19 responsive ${ancho}px datos largos sin overflow`,async({page})=>{
  const s=await escenario(page);s.perfil={nombre:'Nombre'.repeat(16),correo:'a'.repeat(60)+'@example.test'};await page.setViewportSize({width:ancho,height:900});await page.reload();await expect(page.getByText(s.perfil.correo,{exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await editar(page);await expect(nombre(page)).toBeVisible();await expect(page.getByRole('button',{name:'Cancelar',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
});
test('HU07-E20 privacidad almacenamiento y limpieza password',async({page})=>{
  const s=await escenario(page);const secretos=['ClaveFicticia1!','csrf-ficticio-A'];const logs=[];page.on('console',m=>logs.push(m.text()));await editar(page);await cambiarCorreo(page);await guardar(page).click();await expect(exito(page)).toBeVisible();await expect(password(page)).toHaveCount(0);
  const storage=await page.evaluate(async()=>({local:JSON.stringify(localStorage),session:JSON.stringify(sessionStorage),indexed:(await indexedDB.databases()).map(x=>x.name)}));for(const secreto of secretos){expect(JSON.stringify(storage)).not.toContain(secreto);expect(logs.join(' ')).not.toContain(secreto);expect(await page.locator('body').innerText()).not.toContain(secreto);}
  await editar(page);await correo(page).fill('otro@example.test');await password(page).fill('ClaveFicticia1!');await page.getByRole('button',{name:'Cancelar',exact:true}).click();await editar(page);await correo(page).fill('otro@example.test');await expect(password(page)).toHaveValue('');await password(page).fill('ClaveFicticia1!');await page.getByRole('link',{name:'Panel principal',exact:true}).click();await page.getByRole('link',{name:'Mi perfil',exact:true}).click();await editar(page);await correo(page).fill('otro@example.test');await expect(password(page)).toHaveValue('');expect(s.puts).toHaveLength(1);
});

test('HU07-E22 401 CSRF o PUT revalida sesión vigente o inválida sin bucle',async({page})=>{
  for(const origen of ['csrf','put'])for(const vigente of [false,true]){
    await page.route('**/api/v1/auth/sesion',r=>r.fulfill({json:{usuario:{id:'hu07',rol:'USER'}}}));const s=await escenario(page);const revalidacion=deferred();const fasesSesion=[];
    await page.route('**/api/v1/auth/sesion',r=>{fasesSesion.push(new URL(page.url()).pathname);revalidacion.resolve();return r.fulfill(vigente?{json:{usuario:{id:'hu07',rol:'USER'}}}:{status:401,json:{mensaje:'Sesión inválida'}});});
    if(origen==='csrf')await page.route('**/api/v1/auth/csrf',r=>r.fulfill({status:401,json:{codigo:'SESION_INVALIDA'}}));
    else s.onPut=r=>r.fulfill({status:401,json:{codigo:'SESION_INVALIDA'}});
    await page.getByRole('button',{name:'Editar datos',exact:true}).click();if(origen==='put'){await expect(nombre(page)).toBeEnabled();await nombre(page).fill('Cambio');await guardar(page).click();}
    await revalidacion.promise;
    if(!vigente){await expect(page).toHaveURL(app.url+'/login');await expect(page.getByText(perfil.nombre,{exact:true})).toHaveCount(0);}else{await expect(page).toHaveURL(app.url+'/app/perfil');await expect(page.getByRole('button',{name:'Editar datos',exact:true})).toBeVisible();}
    console.info('HU07-E22 fases observadas',JSON.stringify({origen,vigente,rutas:fasesSesion}));expect(fasesSesion.filter(ruta=>ruta==='/app/perfil').length).toBe(1);expect(s.puts.length).toBe(origen==='put'?1:0);
  }
});
test('HU07-E23 CSRF_INVALIDO descarta token y exige reintento explícito',async({page})=>{
  const s=await escenario(page);let fase='rechazo';const tokens=[];s.onPut=async(r,b)=>{tokens.push(r.request().headers()['x-csrf-token']);if(fase==='rechazo')return r.fulfill({status:403,json:{codigo:'CSRF_INVALIDO'}});return r.fulfill({json:{nombre:b.nombre,correo:b.correo}});};await editar(page);await nombre(page).fill('Nombre nuevo');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toContainText('seguridad');await expect(guardar(page)).toBeDisabled();expect(s.puts).toHaveLength(1);fase='aceptar';s.token='csrf-ficticio-B';await page.getByRole('button',{name:'Reintentar protección de seguridad',exact:true}).click();await expect(guardar(page)).toBeEnabled();expect(s.puts).toHaveLength(1);await guardar(page).click();await expect(exito(page)).toBeVisible();expect(tokens).toEqual(['csrf-ficticio-A','csrf-ficticio-B']);
});
test('HU07-E24 PERFIL_CONFLICTO bloquea hasta GET correcto distinto de duplicado',async({page})=>{
  const s=await escenario(page);s.onPut=r=>r.fulfill({status:409,json:{codigo:'PERFIL_CONFLICTO'}});await editar(page);await nombre(page).fill('Mi borrador');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toContainText('otra solicitud');await bloqueo(page,s);s.getError=true;await consultar(page);await expect(page.getByRole('button',{name:'Reintentar',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Editar datos',exact:true})).toHaveCount(0);expect(s.puts).toHaveLength(1);s.getError=false;s.perfil={nombre:'Cambio ajeno observado',correo:perfil.correo};await page.getByRole('button',{name:'Reintentar',exact:true}).click();await expect(page.getByText('Cambio ajeno observado',{exact:true})).toBeVisible();await editar(page);await expect(nombre(page)).toHaveValue(s.perfil.nombre);
});
test('HU07-E25 200 ilegible vacío incompleto y tipos erróneos no confirma falso éxito',async({page})=>{
  for(const body of ['{','',JSON.stringify({nombre:'Solo nombre'}),JSON.stringify({nombre:42,correo:[]})]){
    const s=await escenario(page);s.onPut=r=>r.fulfill({status:200,contentType:'application/json',body});await editar(page);await nombre(page).fill('Cambio');await guardar(page).click();await expect(page.locator('.perfil-error-general')).toContainText('No se pudo confirmar');await expect(exito(page)).toHaveCount(0);await bloqueo(page,s);await consultar(page);await expect(page.getByText(perfil.nombre,{exact:true})).toBeVisible();expect(s.puts).toHaveLength(1);
  }
  // Independent operation A can return late while B is active; never fulfill
  // the same HTTP request twice to manufacture a late response.
  await casoTimeoutPut(page,false);
});
