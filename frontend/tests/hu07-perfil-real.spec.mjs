import { randomUUID } from 'node:crypto';
import { expect,test } from '@playwright/test';
import { iniciarStackLogin } from './fixture-login.mjs';
import { aislarNavegacion,claveFicticia,rellenarRegistro } from './fixture-registro.mjs';
let app;
test.beforeAll(async()=>{app=await iniciarStackLogin();});
test.afterAll(async()=>{await app?.cerrar();});
function respuesta(page,ruta,metodo){return page.waitForResponse(r=>new URL(r.url()).pathname===ruta&&r.request().method()===metodo);}
async function login(page,correo,status){
  await page.goto(app.url+'/login');await page.getByLabel('Correo electrónico',{exact:true}).fill(correo);await page.getByLabel('Contraseña',{exact:true}).fill(claveFicticia);const resp=respuesta(page,'/api/v1/auth/login','POST');await page.getByRole('button',{name:'Iniciar sesión',exact:true}).click();expect((await resp).status()).toBe(status);
}
test('HU07-E21 Mongo real registro CSRF reautenticación persistencia y nuevo login',async({page})=>{
  await aislarNavegacion(page,app.url);const viejo=`hu07-${randomUUID()}@example.test`,nuevo=`hu07-${randomUUID()}@example.test`;
  // No page.route mocks for authentication, CSRF, or profile in this test.
  await page.goto(app.url+'/registro');const f=await rellenarRegistro(page,{nombre:'Cuenta real HU07',correo:viejo,clave:claveFicticia});const registro=respuesta(page,'/api/v1/auth/registro','POST');await f.enviar.click();expect((await registro).status()).toBe(201);
  await login(page,viejo,200);await expect(page).toHaveURL(app.url+'/app');await page.getByRole('link',{name:'Mi perfil',exact:true}).click();await expect(page.getByText(viejo,{exact:true})).toBeVisible();const csrf=respuesta(page,'/api/v1/auth/csrf','GET');await page.getByRole('button',{name:'Editar datos',exact:true}).click();expect((await csrf).status()).toBe(200);
  await page.getByLabel('Nombre',{exact:true}).fill('Nombre persistido HU07');await page.getByLabel('Correo electrónico',{exact:true}).fill(nuevo);await page.getByLabel('Contraseña actual',{exact:true}).fill(claveFicticia);const put=respuesta(page,'/api/v1/perfil','PUT');await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();expect((await put).status()).toBe(200);await expect(page.getByText('Los cambios de tu perfil se han guardado correctamente',{exact:true})).toBeVisible();
  await page.reload();await expect(page.getByText(nuevo,{exact:true})).toBeVisible();await expect(page.getByText('Nombre persistido HU07',{exact:true})).toBeVisible();const logout=respuesta(page,'/api/v1/auth/logout','POST');await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();expect((await logout).status()).toBe(204);await expect(page).toHaveURL(app.url+'/');
  await login(page,viejo,401);await expect(page).toHaveURL(app.url+'/login');await login(page,nuevo,200);await expect(page).toHaveURL(app.url+'/app');await page.getByRole('link',{name:'Mi perfil',exact:true}).click();await expect(page.getByText(nuevo,{exact:true})).toBeVisible();await expect(page.getByText('Nombre persistido HU07',{exact:true})).toBeVisible();
});
